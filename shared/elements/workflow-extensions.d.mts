import type { HYDRA_WORKFLOW_NODE_EXTENSION as HydraExt } from './hydra/workflow-node-adapter.mjs';
import type { FERNA_WORKFLOW_NODE_EXTENSION as FernaExt } from './ferna/workflow-node-adapter.mjs';
import type { TERRA_WORKFLOW_NODE_EXTENSION as TerraExt } from './terra/workflow-node-adapter.mjs';

export type ElementWorkflowNodeExtension = typeof HydraExt | typeof FernaExt | typeof TerraExt;

export declare const ELEMENT_WORKFLOW_EXTENSION_CONTRACT_VERSION: '3.0.0';
export declare const ELEMENT_WORKFLOW_NODE_EXTENSIONS: Readonly<{
  hydra_drive: typeof HydraExt;
  ferna_furnace: typeof FernaExt;
  terra_burrow: typeof TerraExt;
}>;
export declare const ELEMENT_WORKFLOW_EXTENSION_LIST: readonly [typeof HydraExt, typeof FernaExt, typeof TerraExt];
export declare const ELEMENT_WORKFLOW_NODE_KINDS: readonly ['hydra_drive', 'ferna_furnace', 'terra_burrow'];

export declare function getElementWorkflowExtension(nodeKind: string): ElementWorkflowNodeExtension | null;
export declare function isElementWorkflowNodeKind(nodeKind: string): boolean;
export declare function validateElementWorkflowNode(node: Record<string, unknown>): {
  valid: boolean;
  errors: string[];
  warnings: string[];
  normalizedNode: Record<string, unknown> | null;
};
export declare function validateElementWorkflowEdge(
  sourceNode: Record<string, unknown> | null | undefined,
  targetNode: Record<string, unknown> | null | undefined
): {
  compatible: boolean;
  warning: string | null;
  sourcePorts: string[];
  targetAccepts: string[];
};
export declare function executeElementWorkflowNode(args: Record<string, unknown>): Promise<Record<string, unknown>>;

export {
  HYDRA_WORKFLOW_NODE_EXTENSION,
  validateHydraWorkflowNode,
  executeHydraWorkflowNode,
  resolveHydraEmittedPortTypes,
} from './hydra/workflow-node-adapter.mjs';
export {
  FERNA_WORKFLOW_NODE_EXTENSION,
  validateFernaWorkflowNode,
  executeFernaWorkflowNode,
  checkFernaInputCompatibility,
} from './ferna/workflow-node-adapter.mjs';
export {
  TERRA_WORKFLOW_NODE_EXTENSION,
  validateTerraWorkflowNode,
  executeTerraWorkflowNode,
  checkTerraInputCompatibility,
} from './terra/workflow-node-adapter.mjs';
