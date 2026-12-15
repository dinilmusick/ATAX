import type {
  AttachedCapabilityItem,
  BranchingNodeItem,
  CustomEdgeItem,
  EvalNodeItem,
  EvalStatus,
  FieldBreakNodeItem,
  ObjectVariableItem,
  ScriptNodeItem,
  TaskChecklistStepItem,
  TaskGraphNodeData,
  TaskNodeExecutionTrace,
  TaskStepExecutionResult,
  TaskWorkflowRunResult,
  WireTraceRecord,
} from '../types/substrate';
import { evaluateEvalNode, parseTypedHandle } from './executionProjection';
import { assembleFieldsToJson, extractFieldPreviewValue, parseFieldHandleRole } from './graphFields';
import { executeSandboxedScriptAsync, formatScriptValue } from './scriptEngine';
import { adaptLegacyTaskGraphToWorkflow } from '../../shared/capability-workflow-contract.mjs';

export interface CapabilityExecutionContext {
  capabilitySlug: string;
  capabilityId: string;
  endpointSlug?: string;
  title: string;
  nodeId: string;
  input: unknown;
  inputs: Record<string, unknown>;
  variables: Record<string, unknown>;
  taskId: string;
  stepId?: string;
}

export type CapabilityExecutorFn = (
  ctx: CapabilityExecutionContext
) => Promise<unknown> | unknown;

export interface WorkflowExecutionContext {
  workflowId: string;
  workflowSlug: string;
  title: string;
  nodeId: string;
  input: unknown;
  variables: Record<string, unknown>;
  taskId: string;
  stepId?: string;
}

export type WorkflowExecutorFn = (
  ctx: WorkflowExecutionContext
) => Promise<unknown> | unknown;

export interface TaskWorkflowGraphInput {
  task: Pick<TaskGraphNodeData, 'id' | 'readableKey' | 'title' | 'status' | 'evalScript' | 'outputType'>;
  scopeKey: string;
  checklistNodeId: string;
  steps: TaskChecklistStepItem[];
  scriptNodes: ScriptNodeItem[];
  attachedCapabilities: AttachedCapabilityItem[];
  objectVariables: ObjectVariableItem[];
  fieldBreakNodes: FieldBreakNodeItem[];
  evalNodes: EvalNodeItem[];
  branchingNodes: BranchingNodeItem[];
  edges: CustomEdgeItem[];
  onlyStepId?: string | null;
  capabilityExecutor?: CapabilityExecutorFn;
  workflowExecutor?: WorkflowExecutorFn;
  capabilityEndpointsBySlug?: Record<string, string[]>;
  timeoutMs?: number;
}

export function isExecutionEdge(edge: Pick<CustomEdgeItem, 'sourceHandle' | 'targetHandle'>): boolean {
  const src = edge.sourceHandle || '';
  const tgt = edge.targetHandle || '';
  return (
    src.startsWith('exec-step:') ||
    src === 'exec-out' ||
    src.startsWith('exec-out-') ||
    tgt === 'exec-in'
  );
}

function sanitizeJsIdentifier(raw: string, fallback = 'node'): string {
  const cleaned = String(raw || fallback)
    .toLowerCase()
    .replace(/[^a-z0-9_]+/g, '_')
    .replace(/^[^a-z_]/, '_$&')
    .replace(/_+/g, '_')
    .replace(/_$/, '');
  return cleaned || fallback;
}

function parseValueByType(raw: string, valueType?: string): unknown {
  if (valueType === 'number') {
    const n = Number(raw);
    return Number.isFinite(n) ? n : 0;
  }
  if (valueType === 'boolean') {
    const lower = raw.trim().toLowerCase();
    return lower === 'true' || lower === '1';
  }
  if (valueType === 'json' || valueType === 'list') {
    try {
      return JSON.parse(raw);
    } catch {
      return raw;
    }
  }
  const trimmed = raw.trim();
  if (
    (trimmed.startsWith('{') && trimmed.endsWith('}')) ||
    (trimmed.startsWith('[') && trimmed.endsWith(']'))
  ) {
    try {
      return JSON.parse(trimmed);
    } catch {
      return raw;
    }
  }
  return raw;
}

function serializeWireValue(value: unknown): { serialized: string; valueType: string } {
  if (value === undefined) return { serialized: 'undefined', valueType: 'undefined' };
  if (value === null) return { serialized: 'null', valueType: 'null' };
  if (Array.isArray(value)) {
    return { serialized: formatScriptValue(value), valueType: 'list' };
  }
  const t = typeof value;
  if (t === 'object') {
    return { serialized: formatScriptValue(value), valueType: 'json' };
  }
  return { serialized: formatScriptValue(value), valueType: t };
}

function describeNodeKind(
  nodeId: string,
  maps: {
    scripts: Map<string, ScriptNodeItem>;
    caps: Map<string, AttachedCapabilityItem>;
    vars: Map<string, ObjectVariableItem>;
    fieldBreaks: Map<string, FieldBreakNodeItem>;
    evals: Map<string, EvalNodeItem>;
    branches: Map<string, BranchingNodeItem>;
  }
): { kind: string; title: string } {
  const sc = maps.scripts.get(nodeId);
  if (sc) return { kind: 'script_node', title: sc.title };
  const cap = maps.caps.get(nodeId);
  if (cap) return { kind: 'attached_capability', title: cap.title };
  const v = maps.vars.get(nodeId);
  if (v) return { kind: 'object_variable', title: v.name };
  const fb = maps.fieldBreaks.get(nodeId);
  if (fb) return { kind: 'field_break', title: fb.title };
  const ev = maps.evals.get(nodeId);
  if (ev) return { kind: 'eval_node', title: ev.title };
  const br = maps.branches.get(nodeId);
  if (br) return { kind: 'branching', title: br.title };
  return { kind: 'unknown', title: nodeId };
}

/**
 * Compiles a Task Node Workflow graph into a clean, readable Code-Mode JavaScript
 * representation. Every numbered action step becomes an async block chained through
 * its wired capabilities, scripts, variables, field breaks, and intra-task eval gates.
 */
export function compileTaskWorkflowToJS(input: TaskWorkflowGraphInput): string {
  const scopedEdges = input.edges.filter((e) => e.scopeKey === input.scopeKey);
  const scripts = new Map(input.scriptNodes.map((n) => [n.id, n]));
  const caps = new Map(input.attachedCapabilities.map((n) => [n.id, n]));
  const vars = new Map(input.objectVariables.map((n) => [n.id, n]));
  const fieldBreaks = new Map(input.fieldBreakNodes.map((n) => [n.id, n]));
  const evals = new Map(input.evalNodes.map((n) => [n.id, n]));
  const branches = new Map(input.branchingNodes.map((n) => [n.id, n]));
  const maps = { scripts, caps, vars, fieldBreaks, evals, branches };

  const sortedSteps = [...input.steps].sort((a, b) => a.order - b.order);
  const lines: string[] = [
    `/**`,
    ` * ATAX Code-Mode Task Workflow`,
    ` * Task: ${input.task.readableKey} — ${input.task.title}`,
    ` * Compiled from visual node graph (Cloudflare-compatible AST runner)`,
    ` */`,
    `async function runTaskWorkflow(taskInput, capabilities) {`,
    `  const variables = {`,
  ];

  const seenVarNames = new Set<string>();
  for (const v of input.objectVariables) {
    const key = sanitizeJsIdentifier(v.name, 'var');
    if (seenVarNames.has(key)) continue;
    seenVarNames.add(key);
    if (v.portBinding === 'input') {
      lines.push(`    ${key}: taskInput ?? ${JSON.stringify(parseValueByType(v.value || '', v.valueType))},`);
    } else {
      lines.push(`    ${key}: ${JSON.stringify(parseValueByType(v.value || '', v.valueType))},`);
    }
  }
  lines.push(`  };`);
  lines.push(`  const nodeOutputs = {};`);
  lines.push(`  let finalTaskOutput = undefined;`);
  lines.push(``);

  const emitNodeBlock = (nodeId: string, indent: string, emitted: Set<string>) => {
    if (emitted.has(nodeId)) return;
    emitted.add(nodeId);
    const meta = describeNodeKind(nodeId, maps);
    const varIdent = `${sanitizeJsIdentifier(meta.title, meta.kind)}_${sanitizeJsIdentifier(nodeId.slice(-5), 'n')}`;

    const incomingData = scopedEdges.filter(
      (e) => e.target === nodeId && !isExecutionEdge(e)
    );
    lines.push(`${indent}// [${meta.kind}] ${meta.title} (${nodeId})`);
    if (incomingData.length > 0) {
      const pairs = incomingData.map((e) => {
        const key = sanitizeJsIdentifier(e.targetHandle || e.label || 'input', 'input');
        return `${JSON.stringify(key)}: nodeOutputs[${JSON.stringify(e.source)}]`;
      });
      lines.push(`${indent}const inputs_${varIdent} = { ${pairs.join(', ')} };`);
    } else {
      lines.push(`${indent}const inputs_${varIdent} = {};`);
    }

    const sc = scripts.get(nodeId);
    const cap = caps.get(nodeId);
    const ev = evals.get(nodeId);
    const ov = vars.get(nodeId);
    const fb = fieldBreaks.get(nodeId);

    if (sc) {
      const indentedCode = (sc.code || 'return undefined;')
        .split(/\r?\n/)
        .map((l) => `${indent}  ${l}`)
        .join('\n');
      lines.push(`${indent}nodeOutputs[${JSON.stringify(nodeId)}] = await (async (inputs, variables, capabilities, workflows) => {`);
      lines.push(indentedCode);
      lines.push(`${indent}})(inputs_${varIdent}, variables, capabilities, workflows);`);
    } else if (cap) {
      const slug = cap.targetSlug || cap.targetId;
      lines.push(
        `${indent}nodeOutputs[${JSON.stringify(nodeId)}] = await capabilities[${JSON.stringify(slug)}](inputs_${varIdent});`
      );
    } else if (ev) {
      lines.push(
        `${indent}// Intra-task Eval Gate: ${ev.evaluatorScript || 'equals'} (expected: ${JSON.stringify(ev.expectedValue || '')})`
      );
      lines.push(
        `${indent}nodeOutputs[${JSON.stringify(nodeId)}] = assertEvalGate(${JSON.stringify(ev.title)}, inputs_${varIdent}, ${JSON.stringify(ev.expectedValue || '')}, ${JSON.stringify(ev.evaluatorScript || 'equals')});`
      );
    } else if (ov) {
      const vKey = sanitizeJsIdentifier(ov.name, 'var');
      if (ov.operation === 'set') {
        lines.push(`${indent}variables[${JSON.stringify(vKey)}] = Object.values(inputs_${varIdent})[0];`);
        lines.push(`${indent}nodeOutputs[${JSON.stringify(nodeId)}] = variables[${JSON.stringify(vKey)}];`);
        if (ov.portBinding === 'output') {
          lines.push(`${indent}finalTaskOutput = variables[${JSON.stringify(vKey)}];`);
        }
      } else {
        lines.push(`${indent}nodeOutputs[${JSON.stringify(nodeId)}] = variables[${JSON.stringify(vKey)}];`);
      }
    } else if (fb) {
      lines.push(
        `${indent}nodeOutputs[${JSON.stringify(nodeId)}] = ${fb.direction === 'break_output' ? 'extractFields' : 'assembleFields'}(inputs_${varIdent}, ${JSON.stringify(fb.fields.map((f) => f.name))});`
      );
    } else {
      lines.push(`${indent}nodeOutputs[${JSON.stringify(nodeId)}] = Object.values(inputs_${varIdent})[0];`);
    }
    lines.push(``);
  };

  sortedSteps.forEach((step, idx) => {
    lines.push(`  // === Action #${idx + 1}: ${step.title} ===`);
    const stepHandleId = `exec-step:${step.id}`;
    const startEdges = scopedEdges.filter(
      (e) => e.source === input.checklistNodeId && e.sourceHandle === stepHandleId
    );
    const queue = startEdges.map((e) => e.target);
    if (queue.length === 0 && step.scriptNodeIds.length > 0) {
      queue.push(...step.scriptNodeIds);
    }
    const visited = new Set<string>();
    const emitted = new Set<string>();
    while (queue.length > 0) {
      const curr = queue.shift()!;
      if (visited.has(curr)) continue;
      visited.add(curr);
      emitNodeBlock(curr, '  ', emitted);
      const nextExec = scopedEdges.filter(
        (e) => e.source === curr && (isExecutionEdge(e) || !visited.has(e.target))
      );
      for (const ne of nextExec) {
        if (!visited.has(ne.target)) queue.push(ne.target);
      }
    }
  });

  lines.push(`  return finalTaskOutput;`);
  lines.push(`}`);
  return lines.join('\n');
}

/**
 * Executes a Task Node Workflow graph deterministically inside ATAX's AST-sandboxed
 * JavaScript engine (100% Cloudflare Workers compatible, zero eval/new Function).
 *
 * Captures every wire's last passed payload (`wireTraces`), per-node execution trace,
 * intra-task Eval Gate verdicts, and the core Task-Level Evaluator verdict.
 */
export async function executeTaskWorkflow(
  input: TaskWorkflowGraphInput
): Promise<TaskWorkflowRunResult> {
  const startedMs = Date.now();
  const startedAt = new Date(startedMs).toISOString();
  const runId = `wf-run-${startedMs}-${Math.random().toString(36).slice(2, 7)}`;

  const scopedEdges = input.edges.filter((e) => e.scopeKey === input.scopeKey);
  const scripts = new Map(input.scriptNodes.map((n) => [n.id, n]));
  const caps = new Map(input.attachedCapabilities.map((n) => [n.id, n]));
  const vars = new Map(input.objectVariables.map((n) => [n.id, n]));
  const fieldBreaks = new Map(input.fieldBreakNodes.map((n) => [n.id, n]));
  const evals = new Map(input.evalNodes.map((n) => [n.id, n]));
  const branches = new Map(input.branchingNodes.map((n) => [n.id, n]));
  const maps = { scripts, caps, vars, fieldBreaks, evals, branches };

  const compiledJs = compileTaskWorkflowToJS(input);

  const wireTraces: Record<string, WireTraceRecord> = {};
  const nodeTraces: Record<string, TaskNodeExecutionTrace> = {};
  const nodeValues = new Map<string, unknown>();
  const variableStore: Record<string, unknown> = {};

  for (const ov of input.objectVariables) {
    const parsed = parseValueByType(ov.value || '', ov.valueType);
    const key = ov.variableKey || ov.name;
    variableStore[key] = parsed;
    variableStore[ov.name] = parsed;
  }

  let finalOutput: unknown = undefined;
  let lastActionOutput: unknown = undefined;
  let anyStepFailed = false;
  let anyEvalFailed = false;

  const recordWire = (
    edge: CustomEdgeItem,
    value: unknown,
    status: 'ok' | 'error' | 'blocked',
    error?: string | null,
    durationMs?: number | null
  ) => {
    const { serialized, valueType } = serializeWireValue(value);
    wireTraces[edge.id] = {
      edgeId: edge.id,
      sourceNodeId: edge.source,
      targetNodeId: edge.target,
      sourceHandle: edge.sourceHandle ?? null,
      targetHandle: edge.targetHandle ?? null,
      value,
      serializedValue: serialized,
      valueType,
      passedAt: new Date().toISOString(),
      status,
      error: error ?? null,
      durationMs: durationMs ?? null,
    };
  };

  const resolveEdgeOutputValue = (edge: CustomEdgeItem, rawSourceValue: unknown): unknown => {
    const fb = fieldBreaks.get(edge.source);
    if (fb && fb.direction === 'break_output') {
      const parsed = parseTypedHandle(edge.sourceHandle);
      const fieldMeta = parseFieldHandleRole(parsed.role);
      if (fieldMeta) {
        const targetField = fb.fields.find((f) => f.id === fieldMeta.fieldId);
        if (targetField) {
          if (rawSourceValue && typeof rawSourceValue === 'object' && !Array.isArray(rawSourceValue)) {
            return (rawSourceValue as Record<string, unknown>)[targetField.name];
          }
          const extracted = extractFieldPreviewValue(
            typeof rawSourceValue === 'string' ? rawSourceValue : formatScriptValue(rawSourceValue),
            targetField.name
          );
          return extracted !== undefined ? parseValueByType(extracted, targetField.valueType) : undefined;
        }
      }
    }
    return rawSourceValue;
  };

  const executeSingleNode = async (
    nodeId: string,
    stepCtx: { stepId: string; stepIndex: number; title: string },
    resolvingStack: Set<string>
  ): Promise<{ ok: boolean; value: unknown; evalBlocked?: boolean; error?: string | null }> => {
    if (resolvingStack.has(nodeId)) {
      return { ok: false, value: undefined, error: `Cycle detected at node ${nodeId}` };
    }
    resolvingStack.add(nodeId);
    const nodeStart = Date.now();
    const meta = describeNodeKind(nodeId, maps);

    try {
      // 1. Resolve incoming data wires (computing upstream data-only nodes like Variables or FieldBreaks on demand)
      const isTargetScript = scripts.has(nodeId);
      const allIncomingNonExec = scopedEdges.filter(
        (e) => e.target === nodeId && !isExecutionEdge(e)
      );
      const incomingCapBindingEdges = isTargetScript
        ? allIncomingNonExec.filter((e) => (e.targetHandle || '').startsWith('in-cap'))
        : [];
      const incomingDataEdges = isTargetScript
        ? allIncomingNonExec.filter((e) => !(e.targetHandle || '').startsWith('in-cap'))
        : allIncomingNonExec;
      const inputsMap: Record<string, unknown> = {};
      let primaryInput: unknown = undefined;
      let expectedInput: unknown = undefined;

      for (let i = 0; i < incomingDataEdges.length; i += 1) {
        const edge = incomingDataEdges[i];
        if (!nodeValues.has(edge.source)) {
          // Lazily evaluate upstream data provider (e.g., Variable Get, FieldBreak, or upstream pure node)
          const upstreamRes = await executeSingleNode(edge.source, stepCtx, resolvingStack);
          if (!upstreamRes.ok) {
            recordWire(edge, undefined, upstreamRes.evalBlocked ? 'blocked' : 'error', upstreamRes.error);
            if (upstreamRes.evalBlocked) {
              const trace: TaskNodeExecutionTrace = {
                nodeId,
                nodeKind: meta.kind,
                status: 'blocked_eval',
                logs: [],
                error: upstreamRes.error || 'Blocked by upstream Eval Gate',
                durationMs: Date.now() - nodeStart,
                executedAt: new Date().toISOString(),
              };
              nodeTraces[nodeId] = trace;
              return { ok: false, value: undefined, evalBlocked: true, error: trace.error };
            }
          }
        }

        const rawSourceVal = nodeValues.get(edge.source);
        const upstreamTrace = nodeTraces[edge.source];
        if (upstreamTrace?.status === 'blocked_eval') {
          recordWire(edge, undefined, 'blocked', upstreamTrace.error);
          const trace: TaskNodeExecutionTrace = {
            nodeId,
            nodeKind: meta.kind,
            status: 'blocked_eval',
            logs: [],
            error: upstreamTrace.error || 'Blocked by upstream Eval Gate',
            durationMs: Date.now() - nodeStart,
            executedAt: new Date().toISOString(),
          };
          nodeTraces[nodeId] = trace;
          return { ok: false, value: undefined, evalBlocked: true, error: trace.error };
        }

        const passedVal = resolveEdgeOutputValue(edge, rawSourceVal);
        recordWire(edge, passedVal, 'ok', null, Date.now() - nodeStart);

        const tgtHandle = edge.targetHandle || '';
        if (tgtHandle.startsWith('expected-in')) {
          expectedInput = passedVal;
        } else if (tgtHandle.startsWith('source-in') || primaryInput === undefined) {
          primaryInput = passedVal;
        }

        const paramName =
          edge.label && edge.label !== 'flow' && edge.label !== 'exec'
            ? sanitizeJsIdentifier(edge.label, `input_${i + 1}`)
            : sanitizeJsIdentifier(tgtHandle.split(':')[0] || `input_${i + 1}`, `input_${i + 1}`);
        inputsMap[paramName] = passedVal;
        inputsMap[`in_${i}`] = passedVal;
      }

      // 2. Execute according to node kind
      const ov = vars.get(nodeId);
      if (ov) {
        const varKey = ov.variableKey || ov.name;
        let outVal: unknown;
        if (ov.operation === 'set') {
          outVal = primaryInput !== undefined ? primaryInput : parseValueByType(ov.value || '', ov.valueType);
          variableStore[varKey] = outVal;
          variableStore[ov.name] = outVal;
          if (ov.portBinding === 'output') {
            finalOutput = outVal;
          }
        } else {
          outVal =
            variableStore[varKey] !== undefined
              ? variableStore[varKey]
              : parseValueByType(ov.value || '', ov.valueType);
        }
        nodeValues.set(nodeId, outVal);
        const { serialized } = serializeWireValue(outVal);
        nodeTraces[nodeId] = {
          nodeId,
          nodeKind: 'object_variable',
          status: 'success',
          input: primaryInput,
          output: outVal,
          serializedOutput: serialized,
          logs: [],
          error: null,
          durationMs: Date.now() - nodeStart,
          executedAt: new Date().toISOString(),
        };
        return { ok: true, value: outVal };
      }

      const fb = fieldBreaks.get(nodeId);
      if (fb) {
        let outVal: unknown;
        if (fb.direction === 'break_output') {
          outVal = primaryInput;
        } else {
          const fieldVals: Record<string, string | undefined> = {};
          for (const field of fb.fields) {
            const matchEdge = incomingDataEdges.find((e) => {
              const role = parseTypedHandle(e.targetHandle).role;
              return parseFieldHandleRole(role)?.fieldId === field.id;
            });
            if (matchEdge && wireTraces[matchEdge.id]) {
              fieldVals[field.id] = wireTraces[matchEdge.id].serializedValue;
            }
          }
          const jsonStr = assembleFieldsToJson(fb.fields, fieldVals);
          outVal = parseValueByType(jsonStr, 'json');
        }
        nodeValues.set(nodeId, outVal);
        const { serialized } = serializeWireValue(outVal);
        nodeTraces[nodeId] = {
          nodeId,
          nodeKind: 'field_break',
          status: 'success',
          input: primaryInput,
          output: outVal,
          serializedOutput: serialized,
          logs: [],
          error: null,
          durationMs: Date.now() - nodeStart,
          executedAt: new Date().toISOString(),
        };
        return { ok: true, value: outVal };
      }

      const br = branches.get(nodeId);
      if (br) {
        const outVal = primaryInput;
        nodeValues.set(nodeId, outVal);
        const { serialized } = serializeWireValue(outVal);
        nodeTraces[nodeId] = {
          nodeId,
          nodeKind: 'branching',
          status: 'success',
          input: inputsMap,
          output: outVal,
          serializedOutput: serialized,
          logs: [],
          error: null,
          durationMs: Date.now() - nodeStart,
          executedAt: new Date().toISOString(),
        };
        return { ok: true, value: outVal };
      }

      const sc = scripts.get(nodeId);
      if (sc) {
        // Build Code-Mode capability & workflow bindings from `in-cap:capabilities` edges
        const boundCapabilities: Record<string, unknown> = {};
        const boundWorkflows: Record<string, unknown> = {};
        const invokeBoundCapability = async (
          capItem: AttachedCapabilityItem,
          endpointSlug: string | undefined,
          callArg: unknown
        ) => {
          const capSlug = capItem.targetSlug || capItem.targetId;
          if (input.capabilityExecutor) {
            return await input.capabilityExecutor({
              capabilitySlug: capSlug,
              capabilityId: capItem.targetId,
              endpointSlug,
              title: capItem.title,
              nodeId: capItem.id,
              input: callArg,
              inputs: callArg && typeof callArg === 'object' && !Array.isArray(callArg)
                ? (callArg as Record<string, unknown>)
                : { input: callArg },
              variables: { ...variableStore },
              taskId: input.task.id,
              stepId: stepCtx.stepId,
            });
          }
          return {
            capability: capSlug,
            endpoint: endpointSlug || 'default',
            title: capItem.title,
            status: 'executed',
            input: callArg ?? null,
          };
        };

        const invokeBoundWorkflow = async (
          wfItem: AttachedCapabilityItem,
          callArg: unknown
        ) => {
          const wfSlug = wfItem.targetSlug || wfItem.targetId;
          if (input.workflowExecutor) {
            return await input.workflowExecutor({
              workflowId: wfItem.targetId,
              workflowSlug: wfSlug,
              title: wfItem.title,
              nodeId: wfItem.id,
              input: callArg,
              variables: { ...variableStore },
              taskId: input.task.id,
              stepId: stepCtx.stepId,
            });
          }
          return {
            workflow: wfSlug,
            workflowId: wfItem.targetId,
            title: wfItem.title,
            status: 'executed',
            input: callArg ?? null,
          };
        };

        const capRegistryByKey = new Map<string, AttachedCapabilityItem>();
        const wfRegistryByKey = new Map<string, AttachedCapabilityItem>();

        for (const capEdge of incomingCapBindingEdges) {
          const attached = caps.get(capEdge.source);
          if (!attached) continue;
          const slug = attached.targetSlug || attached.targetId;
          const ident = sanitizeJsIdentifier(slug, 'cap');
          recordWire(capEdge, `bound:${attached.kind}:${slug}`, 'ok', null, 0);

          if (attached.kind === 'workflow') {
            const wfFn = (arg?: unknown) => invokeBoundWorkflow(attached, arg);
            boundWorkflows[slug] = wfFn;
            boundWorkflows[attached.targetId] = wfFn;
            boundWorkflows[ident] = wfFn;
            wfRegistryByKey.set(slug, attached);
            wfRegistryByKey.set(attached.targetId, attached);
            wfRegistryByKey.set(ident, attached);
          } else {
            const baseCapFn = (arg?: unknown) => invokeBoundCapability(attached, undefined, arg);
            const capHandle = Object.assign(baseCapFn, {
              slug,
              id: attached.targetId,
              title: attached.title,
              call: (endpointSlug: string, arg?: unknown) =>
                invokeBoundCapability(attached, String(endpointSlug || '').trim() || undefined, arg),
              endpoint: (endpointSlug: string, arg?: unknown) =>
                invokeBoundCapability(attached, String(endpointSlug || '').trim() || undefined, arg),
            });
            const knownEndpoints = input.capabilityEndpointsBySlug?.[slug] || [];
            for (const epSlug of knownEndpoints) {
              (capHandle as unknown as Record<string, unknown>)[epSlug] = (arg?: unknown) =>
                invokeBoundCapability(attached, epSlug, arg);
            }
            const capProxy = new Proxy(capHandle, {
              get(target, prop, receiver) {
                if (typeof prop === 'string' && !(prop in target) && prop !== 'then' && !prop.startsWith('__')) {
                  return (arg?: unknown) => invokeBoundCapability(attached, prop, arg);
                }
                return Reflect.get(target, prop, receiver);
              },
            });
            boundCapabilities[slug] = capProxy;
            boundCapabilities[attached.targetId] = capProxy;
            boundCapabilities[ident] = capProxy;
            capRegistryByKey.set(slug, attached);
            capRegistryByKey.set(attached.targetId, attached);
            capRegistryByKey.set(ident, attached);
          }
        }

        const callCapability = (capKey: string, endpointOrArgs?: unknown, maybeArgs?: unknown) => {
          const item = capRegistryByKey.get(String(capKey || ''));
          if (!item) {
            throw new Error(`Capability "${capKey}" is not wired into this ScriptNode (connect via in-cap:capabilities).`);
          }
          if (typeof endpointOrArgs === 'string') {
            return invokeBoundCapability(item, endpointOrArgs, maybeArgs);
          }
          return invokeBoundCapability(item, undefined, endpointOrArgs);
        };

        const callWorkflow = (wfKey: string, arg?: unknown) => {
          const item = wfRegistryByKey.get(String(wfKey || ''));
          if (!item) {
            throw new Error(`Workflow "${wfKey}" is not wired into this ScriptNode (connect via in-cap:capabilities).`);
          }
          return invokeBoundWorkflow(item, arg);
        };

        const execRes = await executeSandboxedScriptAsync(sc.code, {
          timeoutMs: input.timeoutMs ?? 250,
          context: {
            input: primaryInput,
            inputs: inputsMap,
            prev: lastActionOutput,
            variables: { ...variableStore },
            capabilities: boundCapabilities,
            workflows: boundWorkflows,
            callCapability,
            callWorkflow,
            task: {
              id: input.task.id,
              readableKey: input.task.readableKey,
              title: input.task.title,
              status: input.task.status,
            },
            step: stepCtx,
          },
        });
        if (!execRes.ok) {
          nodeTraces[nodeId] = {
            nodeId,
            nodeKind: 'script_node',
            status: 'error',
            input: primaryInput,
            output: undefined,
            serializedOutput: null,
            logs: execRes.logs,
            error: execRes.error || 'Script execution failed',
            durationMs: execRes.durationMs,
            executedAt: new Date().toISOString(),
          };
          return { ok: false, value: undefined, error: execRes.error || 'Script execution failed' };
        }
        nodeValues.set(nodeId, execRes.value);
        lastActionOutput = execRes.value;
        nodeTraces[nodeId] = {
          nodeId,
          nodeKind: 'script_node',
          status: 'success',
          input: primaryInput,
          output: execRes.value,
          serializedOutput: execRes.output,
          logs: execRes.logs,
          error: null,
          durationMs: execRes.durationMs,
          executedAt: new Date().toISOString(),
        };
        return { ok: true, value: execRes.value };
      }

      const cap = caps.get(nodeId);
      if (cap) {
        const capSlug = cap.targetSlug || cap.targetId;
        let capResult: unknown;
        if (input.capabilityExecutor) {
          capResult = await input.capabilityExecutor({
            capabilitySlug: capSlug,
            capabilityId: cap.targetId,
            title: cap.title,
            nodeId: cap.id,
            input: primaryInput,
            inputs: inputsMap,
            variables: { ...variableStore },
            taskId: input.task.id,
            stepId: stepCtx.stepId,
          });
        } else {
          capResult = {
            capability: capSlug,
            title: cap.title,
            status: 'executed',
            input: primaryInput ?? null,
          };
        }
        nodeValues.set(nodeId, capResult);
        lastActionOutput = capResult;
        const { serialized } = serializeWireValue(capResult);
        nodeTraces[nodeId] = {
          nodeId,
          nodeKind: 'attached_capability',
          status: 'success',
          input: primaryInput,
          output: capResult,
          serializedOutput: serialized,
          logs: [`Invoked capability ${capSlug}`],
          error: null,
          durationMs: Date.now() - nodeStart,
          executedAt: new Date().toISOString(),
        };
        return { ok: true, value: capResult };
      }

      const ev = evals.get(nodeId);
      if (ev) {
        const evalSource =
          primaryInput !== undefined
            ? formatScriptValue(primaryInput)
            : lastActionOutput !== undefined
              ? formatScriptValue(lastActionOutput)
              : null;
        const evalExpected =
          expectedInput !== undefined ? formatScriptValue(expectedInput) : ev.expectedValue;
        const evalRes = evaluateEvalNode({
          sourceValue: evalSource,
          expectedValue: evalExpected,
          evaluatorScript: ev.evaluatorScript,
        });
        if (evalRes.status !== 'pass') {
          anyEvalFailed = true;
          nodeTraces[nodeId] = {
            nodeId,
            nodeKind: 'eval_node',
            status: 'blocked_eval',
            input: primaryInput ?? lastActionOutput,
            output: null,
            serializedOutput: null,
            logs: [`Eval Gate "${ev.title}" FAILED: ${evalRes.reason}`],
            error: evalRes.reason,
            durationMs: Date.now() - nodeStart,
            executedAt: new Date().toISOString(),
          };
          return {
            ok: false,
            value: null,
            evalBlocked: true,
            error: `Eval Gate "${ev.title}" failed: ${evalRes.reason}`,
          };
        }
        const releasedVal = primaryInput !== undefined ? primaryInput : lastActionOutput;
        nodeValues.set(nodeId, releasedVal);
        const { serialized } = serializeWireValue(releasedVal);
        nodeTraces[nodeId] = {
          nodeId,
          nodeKind: 'eval_node',
          status: 'success',
          input: releasedVal,
          output: releasedVal,
          serializedOutput: serialized,
          logs: [`Eval Gate "${ev.title}" PASSED: ${evalRes.reason}`],
          error: null,
          durationMs: Date.now() - nodeStart,
          executedAt: new Date().toISOString(),
        };
        return { ok: true, value: releasedVal };
      }

      return { ok: true, value: primaryInput };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      nodeTraces[nodeId] = {
        nodeId,
        nodeKind: meta.kind,
        status: 'error',
        logs: [],
        error: msg,
        durationMs: Date.now() - nodeStart,
        executedAt: new Date().toISOString(),
      };
      return { ok: false, value: undefined, error: msg };
    } finally {
      resolvingStack.delete(nodeId);
    }
  };

  // Execute numbered checklist steps in order
  const sortedSteps = [...input.steps].sort((a, b) => a.order - b.order);
  const stepsToRun = input.onlyStepId
    ? sortedSteps.filter((s) => s.id === input.onlyStepId)
    : sortedSteps;

  const stepResults: TaskStepExecutionResult[] = [];

  for (let i = 0; i < stepsToRun.length; i += 1) {
    const step = stepsToRun[i];
    const stepIndex = sortedSteps.findIndex((s) => s.id === step.id);
    const stepStart = Date.now();
    const stepHandleId = `exec-step:${step.id}`;
    const startEdges = scopedEdges.filter(
      (e) => e.source === input.checklistNodeId && e.sourceHandle === stepHandleId
    );

    const queue: Array<{ nodeId: string; viaEdge?: CustomEdgeItem }> = startEdges.map((e) => ({
      nodeId: e.target,
      viaEdge: e,
    }));

    // Fallback: if no exec wire is drawn yet, still run scripts linked on the step row
    if (queue.length === 0 && step.scriptNodeIds.length > 0) {
      for (const sid of step.scriptNodeIds) {
        if (scripts.has(sid)) {
          queue.push({ nodeId: sid });
        }
      }
    }

    const executedNodeIds: string[] = [];
    let stepOutput: unknown = undefined;
    let stepError: string | null = null;
    let failedNodeId: string | null = null;
    let stepEvalStatus: EvalStatus | null = null;
    const visitedInStep = new Set<string>();

    while (queue.length > 0) {
      const current = queue.shift()!;
      if (visitedInStep.has(current.nodeId)) continue;
      visitedInStep.add(current.nodeId);

      const res = await executeSingleNode(
        current.nodeId,
        { stepId: step.id, stepIndex, title: step.title },
        new Set<string>()
      );
      executedNodeIds.push(current.nodeId);

      if (current.viaEdge && isExecutionEdge(current.viaEdge)) {
        recordWire(
          current.viaEdge,
          res.ok ? (res.value ?? { step: step.title, triggered: true }) : null,
          res.ok ? 'ok' : res.evalBlocked ? 'blocked' : 'error',
          res.error ?? null,
          Date.now() - stepStart
        );
      }

      if (evals.has(current.nodeId)) {
        stepEvalStatus = res.ok ? 'pass' : 'fail';
      }

      if (!res.ok) {
        stepError = res.error || 'Node execution failed';
        failedNodeId = current.nodeId;
        // Mark any outgoing edges from the failed/blocked node as blocked
        const blockedOutgoing = scopedEdges.filter((e) => e.source === current.nodeId);
        for (const be of blockedOutgoing) {
          recordWire(be, null, res.evalBlocked ? 'blocked' : 'error', stepError);
        }
        break;
      }

      if (res.value !== undefined) {
        stepOutput = res.value;
      }

      // Follow outgoing execution wires first, then outgoing data wires to downstream processing/eval/setter nodes
      const outgoingExec = scopedEdges.filter(
        (e) => e.source === current.nodeId && isExecutionEdge(e)
      );
      const outgoingData = scopedEdges.filter(
        (e) => e.source === current.nodeId && !isExecutionEdge(e)
      );

      for (const oe of outgoingExec) {
        if (!visitedInStep.has(oe.target)) {
          queue.push({ nodeId: oe.target, viaEdge: oe });
        }
      }
      for (const od of outgoingData) {
        if (!visitedInStep.has(od.target)) {
          queue.push({ nodeId: od.target, viaEdge: od });
        }
      }
    }

    const stepPassed = !stepError;
    if (!stepPassed) {
      anyStepFailed = true;
    }

    stepResults.push({
      stepId: step.id,
      stepIndex,
      title: step.title,
      status: executedNodeIds.length === 0 ? 'skipped' : stepPassed ? 'passed' : 'failed',
      output: stepOutput,
      serializedOutput: stepOutput !== undefined ? formatScriptValue(stepOutput) : null,
      evalStatus: stepEvalStatus,
      failedNodeId,
      error: stepError,
      durationMs: Date.now() - stepStart,
      executedNodeIds,
    });

    // Halt subsequent steps if an earlier action step failed so debugging stops at exact root cause
    if (!stepPassed) {
      break;
    }
  }

  // If no explicit Set Output variable node wrote finalOutput, use the last action output
  if (finalOutput === undefined && lastActionOutput !== undefined) {
    finalOutput = lastActionOutput;
  }

  // Evaluate core Task-Level Evaluator if present and not already failed
  let taskEvalResult: TaskWorkflowRunResult['taskEvalResult'] = null;
  const taskLevelEval =
    input.evalNodes.find((e) => e.id.startsWith(`task-internal:${input.task.id}:eval:`)) ||
    input.evalNodes[input.evalNodes.length - 1] ||
    null;

  if (taskLevelEval) {
    const alreadyEvaluated = nodeTraces[taskLevelEval.id];
    if (alreadyEvaluated) {
      const passed = alreadyEvaluated.status === 'success';
      taskEvalResult = {
        evalNodeId: taskLevelEval.id,
        status: passed ? 'pass' : 'fail',
        outputReleased: passed,
        reason: alreadyEvaluated.error || alreadyEvaluated.logs[0] || (passed ? 'Passed' : 'Failed'),
      };
    } else if (finalOutput !== undefined) {
      const evalRes = evaluateEvalNode({
        sourceValue: formatScriptValue(finalOutput),
        expectedValue: taskLevelEval.expectedValue,
        evaluatorScript: taskLevelEval.evaluatorScript || input.task.evalScript || 'nonempty',
      });
      if (evalRes.status !== 'pass') {
        anyEvalFailed = true;
      }
      nodeTraces[taskLevelEval.id] = {
        nodeId: taskLevelEval.id,
        nodeKind: 'eval_node',
        status: evalRes.status === 'pass' ? 'success' : 'blocked_eval',
        input: finalOutput,
        output: evalRes.outputReleased ? finalOutput : null,
        serializedOutput: evalRes.outputValue,
        logs: [`Task Evaluator "${taskLevelEval.title}": ${evalRes.reason}`],
        error: evalRes.status === 'pass' ? null : evalRes.reason,
        durationMs: 0,
        executedAt: new Date().toISOString(),
      };
      taskEvalResult = {
        evalNodeId: taskLevelEval.id,
        status: evalRes.status,
        outputReleased: evalRes.outputReleased,
        reason: evalRes.reason,
      };
    }
  }

  const completedMs = Date.now();
  const status: TaskWorkflowRunResult['status'] = anyStepFailed
    ? anyEvalFailed
      ? 'eval_failed'
      : 'failed'
    : anyEvalFailed
      ? 'eval_failed'
      : 'passed';

  return {
    runId,
    taskId: input.task.id,
    scopeKey: input.scopeKey,
    startedAt,
    completedAt: new Date(completedMs).toISOString(),
    durationMs: completedMs - startedMs,
    status,
    stepResults,
    nodeTraces,
    wireTraces,
    finalOutput,
    serializedFinalOutput: finalOutput !== undefined ? formatScriptValue(finalOutput) : null,
    taskEvalResult,
    compiledJs,
    error: stepResults.find((s) => s.error)?.error || (taskEvalResult?.status === 'fail' ? taskEvalResult.reason : null),
  };
}

/**
 * Converts a Task visual graph into the canonical Capability Workflow definition
 * so Tasks share the exact same workflow schema as temporary and saved workflows.
 */
export function compileTaskToCanonicalWorkflow(input: TaskWorkflowGraphInput) {
  return adaptLegacyTaskGraphToWorkflow({
    task: input.task,
    attachedCapabilities: input.attachedCapabilities,
    scriptNodes: input.scriptNodes,
    evalNodes: input.evalNodes,
    branchingNodes: input.branchingNodes,
    edges: input.edges,
  });
}
