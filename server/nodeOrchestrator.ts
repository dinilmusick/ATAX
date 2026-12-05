import {
  NodeOrchestrator as BaseNodeOrchestrator,
  createNodeOrchestrator as baseCreateNodeOrchestrator,
  buildNodeTree,
} from '../tools/atax-mcp/node-orchestrator.mjs';

export type WorkNodeLevel = 'vision' | 'goal' | 'task';
export type WorkNodeStatus =
  | 'draft'
  | 'decomposing'
  | 'ready'
  | 'in_progress'
  | 'completed'
  | 'blocked'
  | 'failed';

export interface WorkNode {
  id: string;
  nodeKey: string;
  level: WorkNodeLevel;
  parentId: string | null;
  systemKey: string;
  title: string;
  description: string;
  status: WorkNodeStatus;
  progress: number;
  leafTotal: number;
  leafCompleted: number;
  autoDecompose: boolean;
  isLeaf: boolean;
  socketKind: 'decompose' | 'execute';
  claimToken: string | null;
  claimedBy: string | null;
  claimedAt: string | null;
  claimExpiresAt: string | null;
  result: Record<string, unknown>;
  evidence: unknown[];
  metadata: Record<string, unknown>;
  constraints?: string[];
  createdBy: string;
  createdAt: string;
  updatedAt: string;
  completedAt: string | null;
}

export interface GraphMetrics {
  totalNodes: number;
  visions: number;
  goals: number;
  tasks: number;
  readySocketsCount: number;
  decomposingCount: number;
  inProgressCount: number;
  completedCount: number;
  overallProgress: number;
}

export interface GraphQueryResult {
  nodes: WorkNode[];
  tree: Array<WorkNode & { children: WorkNode[] }>;
  readySockets: WorkNode[];
  metrics: GraphMetrics;
}

export interface ClaimSocketResult {
  claimed: boolean;
  socket: WorkNode | null;
  constraints?: string[];
  ruleSets?: Array<{
    id: string;
    name: string;
    scopeKey: string;
    inherited: boolean;
    rules: string[];
  }>;
  reason: string | null;
}

export interface CommitSocketResult {
  committed: boolean;
  node: WorkNode;
  createdChildren: WorkNode[];
}

export interface SweepResult {
  swept: boolean;
  limit: number;
  created: number;
  [key: string]: unknown;
}

export interface NodeOrchestratorOptions {
  db?: unknown;
  onAutoDecompose?: (node: WorkNode) => Promise<void> | void;
  onAdminSweep?: (opts: { limit: number }) => Promise<Record<string, unknown>> | Record<string, unknown>;
}

export { BaseNodeOrchestrator as NodeOrchestrator, buildNodeTree };

export function createNodeOrchestrator(options: NodeOrchestratorOptions = {}) {
  return baseCreateNodeOrchestrator(options);
}
