import type {
  CustomEdgeItem,
  WorkflowDefinition,
  WorkflowSubWorkflowNodeItem,
} from '../types/substrate';
import {
  MAX_WORKFLOW_EDGES,
  MAX_WORKFLOW_NODES,
  validateWorkflowPortCompatibility,
} from '../../shared/capability-workflow-contract.mjs';
import type { WorkflowOperationPermissionScope } from './workflowModuleCatalog';

export interface WorkflowValidationIssue {
  id: string;
  severity: 'error' | 'warning';
  code:
    | 'sub_workflow_cycle'
    | 'graph_edge_cycle'
    | 'self_loop'
    | 'port_incompatible'
    | 'port_warning'
    | 'node_limit_exceeded'
    | 'edge_limit_exceeded';
  message: string;
  nodeIds?: string[];
  edgeId?: string;
}

export interface WorkflowConfirmationRequirement {
  nodeId: string;
  nodeLabel: string;
  moduleId: string;
  operation: string;
  permissionScope: WorkflowOperationPermissionScope;
  reason: string;
}

export type WorkflowReadinessState =
  | 'empty'
  | 'blocked_validation'
  | 'confirmation_required'
  | 'ready';

export interface WorkflowGraphValidationSummary {
  valid: boolean;
  readinessState: WorkflowReadinessState;
  errors: WorkflowValidationIssue[];
  warnings: WorkflowValidationIssue[];
  confirmationItems: WorkflowConfirmationRequirement[];
  permissionScopes: WorkflowOperationPermissionScope[];
}

export interface ValidatableWorkflowNode {
  id: string;
  kind: string;
  label: string;
  moduleId?: string;
  operation?: string;
  assetKind?: string;
  tags?: string[];
  targetWorkflowId?: string;
  requiresConfirmation?: boolean;
  permissionScope?: WorkflowOperationPermissionScope;
}

/**
 * Finds the exact human-readable cycle chain if `parentWorkflowId` calls
 * `candidateChildWorkflowId` directly or transitively.
 */
export function findSubWorkflowCyclePath(
  parentWorkflowId: string,
  candidateChildWorkflowId: string,
  allSubWorkflowNodes: WorkflowSubWorkflowNodeItem[],
  workflowsById: Map<string, Pick<WorkflowDefinition, 'id' | 'name'>>
): string[] | null {
  if (!parentWorkflowId || !candidateChildWorkflowId) return null;
  const labelOf = (id: string) => workflowsById.get(id)?.name || id;
  if (parentWorkflowId === candidateChildWorkflowId) {
    return [labelOf(parentWorkflowId), labelOf(parentWorkflowId)];
  }

  const adj = new Map<string, string[]>();
  for (const node of allSubWorkflowNodes) {
    const list = adj.get(node.workflowId) ?? [];
    list.push(node.targetWorkflowId);
    adj.set(node.workflowId, list);
  }

  const queue: Array<{ curr: string; path: string[] }> = [
    { curr: candidateChildWorkflowId, path: [parentWorkflowId, candidateChildWorkflowId] },
  ];
  const visited = new Set<string>();
  while (queue.length > 0) {
    const { curr, path } = queue.shift()!;
    if (visited.has(curr)) continue;
    visited.add(curr);
    for (const nextId of adj.get(curr) ?? []) {
      if (nextId === parentWorkflowId) {
        return [...path, parentWorkflowId].map(labelOf);
      }
      if (!visited.has(nextId)) {
        queue.push({ curr: nextId, path: [...path, nextId] });
      }
    }
  }
  return null;
}

/**
 * Detects directed cycles within a single Workflow Node Graph's edges.
 */
export function detectGraphEdgeCycles(
  nodeIds: string[],
  edges: Array<Pick<CustomEdgeItem, 'id' | 'source' | 'target'>>
): string[][] {
  const adj = new Map<string, string[]>();
  for (const id of nodeIds) adj.set(id, []);
  for (const e of edges) {
    if (!adj.has(e.source)) adj.set(e.source, []);
    adj.get(e.source)!.push(e.target);
  }

  const state = new Map<string, 0 | 1 | 2>(); // 0=unvisited, 1=visiting, 2=done
  const stack: string[] = [];
  const cycles: string[][] = [];
  const seenSignatures = new Set<string>();

  const dfs = (u: string) => {
    state.set(u, 1);
    stack.push(u);
    for (const v of adj.get(u) ?? []) {
      const st = state.get(v) ?? 0;
      if (st === 1) {
        const idx = stack.indexOf(v);
        if (idx >= 0) {
          const cycle = [...stack.slice(idx), v];
          const sig = cycle.join('->');
          if (!seenSignatures.has(sig)) {
            seenSignatures.add(sig);
            cycles.push(cycle);
          }
        }
      } else if (st === 0) {
        dfs(v);
      }
    }
    stack.pop();
    state.set(u, 2);
  };

  for (const id of adj.keys()) {
    if ((state.get(id) ?? 0) === 0) dfs(id);
  }
  return cycles;
}

function extractPortSemanticType(handleId?: string | null): string | null {
  if (!handleId) return null;
  const parts = String(handleId).split(':');
  return parts.length >= 2 ? parts[1].toLowerCase() : null;
}

const PORT_COMPATIBILITY_RULES: Record<string, ReadonlySet<string>> = {
  mcp: new Set(['mcp', 'any', 'input', 'output', 'context']),
  api: new Set(['api', 'any', 'input', 'output', 'asset', 'deployable']),
  scripts: new Set(['scripts', 'any', 'input', 'output', 'asset', 'artifact']),
  repo: new Set(['repo', 'any', 'asset', 'deployable', 'input', 'output']),
  skills: new Set(['skills', 'any', 'context', 'input', 'output']),
  context: new Set(['context', 'any', 'query', 'input', 'output']),
  query: new Set(['query', 'any', 'context', 'input', 'output']),
  asset: new Set(['asset', 'any', 'deployable', 'artifact', 'repo', 'scripts', 'api', 'input', 'output']),
  artifact: new Set(['artifact', 'any', 'deployable', 'asset', 'input', 'output']),
  deployable: new Set(['deployable', 'any', 'artifact', 'asset', 'repo', 'input', 'output']),
  deployment: new Set(['deployment', 'any', 'context', 'input', 'output']),
};

export function validateWorkflowEdgePortCompatibility(params: {
  sourceNode: ValidatableWorkflowNode;
  targetNode: ValidatableWorkflowNode;
  sourceHandle?: string | null;
  targetHandle?: string | null;
}): {
  compatible: boolean;
  severity: 'ok' | 'warning' | 'error';
  code?: 'port_incompatible' | 'port_warning';
  message: string | null;
} {
  const { sourceNode, targetNode, sourceHandle, targetHandle } = params;

  // 1. Canonical contract check (e.g., Hydra media -> Terra Burrow deployable)
  const contractCheck = validateWorkflowPortCompatibility(sourceNode, targetNode);
  if (!contractCheck.compatible) {
    return {
      compatible: false,
      severity: 'error',
      code: 'port_incompatible',
      message:
        contractCheck.warning ||
        `Incompatible connection from "${sourceNode.label}" to "${targetNode.label}".`,
    };
  }

  // 2. Typed handle semantic check
  const srcType = extractPortSemanticType(sourceHandle);
  const tgtType = extractPortSemanticType(targetHandle);
  if (srcType && tgtType && srcType !== tgtType && srcType !== 'any' && tgtType !== 'any') {
    const allowedTargets = PORT_COMPATIBILITY_RULES[srcType];
    if (allowedTargets && !allowedTargets.has(tgtType)) {
      return {
        compatible: false,
        severity: 'error',
        code: 'port_incompatible',
        message: `Typed port mismatch: "${sourceNode.label}" emits "${srcType}" which is incompatible with "${targetNode.label}" input "${tgtType}".`,
      };
    }
  }

  return { compatible: true, severity: 'ok', message: null };
}

const DESTRUCTIVE_OR_CONFIRM_OPS = new Set<string>([
  'delete',
  'restore',
  'deploy',
  'redeploy',
  'restart',
  'pause',
  'run',
  'exec_script',
]);

export function evaluateWorkflowGraphValidation(params: {
  workflowId: string;
  nodes: ValidatableWorkflowNode[];
  edges: Array<Pick<CustomEdgeItem, 'id' | 'source' | 'target' | 'sourceHandle' | 'targetHandle'>>;
  allSubWorkflowNodes: WorkflowSubWorkflowNodeItem[];
  allWorkflows: Array<Pick<WorkflowDefinition, 'id' | 'name'>>;
}): WorkflowGraphValidationSummary {
  const { workflowId, nodes, edges, allSubWorkflowNodes, allWorkflows } = params;
  const errors: WorkflowValidationIssue[] = [];
  const warnings: WorkflowValidationIssue[] = [];
  const confirmationItems: WorkflowConfirmationRequirement[] = [];
  const permissionSet = new Set<WorkflowOperationPermissionScope>();

  const nodesById = new Map(nodes.map((n) => [n.id, n]));
  const workflowsById = new Map(allWorkflows.map((w) => [w.id, w]));

  if (nodes.length > MAX_WORKFLOW_NODES) {
    errors.push({
      id: 'err-node-limit',
      severity: 'error',
      code: 'node_limit_exceeded',
      message: `Workflow has ${nodes.length} nodes, exceeding the maximum of ${MAX_WORKFLOW_NODES}.`,
    });
  }
  if (edges.length > MAX_WORKFLOW_EDGES) {
    errors.push({
      id: 'err-edge-limit',
      severity: 'error',
      code: 'edge_limit_exceeded',
      message: `Workflow has ${edges.length} edges, exceeding the maximum of ${MAX_WORKFLOW_EDGES}.`,
    });
  }

  // 1. Check self-loops and typed port compatibility
  for (const edge of edges) {
    if (edge.source === edge.target) {
      errors.push({
        id: `err-self-${edge.id}`,
        severity: 'error',
        code: 'self_loop',
        edgeId: edge.id,
        nodeIds: [edge.source],
        message: `Self-loop detected on node "${nodesById.get(edge.source)?.label || edge.source}".`,
      });
      continue;
    }
    const sourceNode = nodesById.get(edge.source);
    const targetNode = nodesById.get(edge.target);
    if (sourceNode && targetNode) {
      const check = validateWorkflowEdgePortCompatibility({
        sourceNode,
        targetNode,
        sourceHandle: edge.sourceHandle,
        targetHandle: edge.targetHandle,
      });
      if (!check.compatible && check.message) {
        errors.push({
          id: `err-port-${edge.id}`,
          severity: 'error',
          code: 'port_incompatible',
          edgeId: edge.id,
          nodeIds: [edge.source, edge.target],
          message: check.message,
        });
      }
    }
  }

  // 2. Check intra-graph directed cycles
  const edgeCycles = detectGraphEdgeCycles(
    nodes.map((n) => n.id),
    edges
  );
  edgeCycles.forEach((cycle, idx) => {
    const labelPath = cycle.map((id) => nodesById.get(id)?.label || id).join(' → ');
    errors.push({
      id: `err-graph-cycle-${idx}`,
      severity: 'error',
      code: 'graph_edge_cycle',
      nodeIds: cycle,
      message: `Directed graph cycle detected: ${labelPath}. Remove a cyclic edge before execution.`,
    });
  });

  // 3. Check direct & transitive sub-workflow recursion cycles
  for (const node of nodes) {
    if (node.kind === 'sub_workflow' && node.targetWorkflowId) {
      const cyclePath = findSubWorkflowCyclePath(
        workflowId,
        node.targetWorkflowId,
        allSubWorkflowNodes,
        workflowsById
      );
      if (cyclePath) {
        errors.push({
          id: `err-subwf-cycle-${node.id}`,
          severity: 'error',
          code: 'sub_workflow_cycle',
          nodeIds: [node.id],
          message: `Nested Workflow recursion cycle blocked: ${cyclePath.join(' → ')}.`,
        });
      }
    }
  }

  // 4. Collect permission scopes & confirmation requirements
  for (const node of nodes) {
    const op = String(node.operation || '').toLowerCase();
    const needsConfirm =
      Boolean(node.requiresConfirmation) || DESTRUCTIVE_OR_CONFIRM_OPS.has(op);
    const scope: WorkflowOperationPermissionScope =
      node.permissionScope ||
      (op === 'delete' || op === 'pause'
        ? 'destructive'
        : op === 'write' || op === 'deploy' || op === 'redeploy' || op === 'restore' || op === 'store_memory'
          ? 'write'
          : op === 'run' || op === 'build' || op === 'exec_script' || op === 'invoke' || op === 'restart'
            ? 'execute'
            : 'read');
    permissionSet.add(scope);

    if (needsConfirm) {
      confirmationItems.push({
        nodeId: node.id,
        nodeLabel: node.label,
        moduleId: node.moduleId || node.kind,
        operation: op || node.kind,
        permissionScope: scope,
        reason: `${node.label} (${op || node.kind}) performs a side-effecting or destructive operation and requires explicit confirmation.`,
      });
    }
  }

  const valid = errors.length === 0;
  const readinessState: WorkflowReadinessState =
    nodes.length === 0
      ? 'empty'
      : !valid
        ? 'blocked_validation'
        : confirmationItems.length > 0
          ? 'confirmation_required'
          : 'ready';

  return {
    valid,
    readinessState,
    errors,
    warnings,
    confirmationItems,
    permissionScopes: Array.from(permissionSet),
  };
}
