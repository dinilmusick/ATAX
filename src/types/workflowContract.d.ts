declare module '*capability-workflow-contract.mjs' {
  export const BRAIN_CONTEXT_NODE_KIND: 'brain_context';
  export const BRAIN_CONTEXT_NODE_OPERATIONS: readonly string[];
  export const WORKFLOW_NODE_KINDS: readonly string[];
  export const MAX_WORKFLOW_NODES: number;
  export const MAX_WORKFLOW_EDGES: number;
  export const MAX_WORKFLOW_FAN_OUT: number;
  export const MAX_SUBWORKFLOW_DEPTH: number;
  export function validateWorkflowPortCompatibility(
    sourceNode: { id?: string; kind?: string; assetKind?: string; tags?: string[] },
    targetNode: { id?: string; kind?: string }
  ): { compatible: boolean; warning: string | null };
}
