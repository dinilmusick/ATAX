/**
 * Unified Element Workflow Extension Registry (Hydra, Ferna, Terra).
 *
 * Exposes all existing element module-owned Techne Workflow Node Extensions
 * through a single runtime-agnostic surface so Techne core can register and
 * dispatch `hydra_drive`, `ferna_furnace`, and `terra_burrow` nodes without
 * duplicating module contracts, validation, port compatibility, or execution
 * logic inside Techne core.
 */

import { HYDRA_DRIVE_NODE_KIND } from './hydra/contract.mjs';
import { FERNA_FURNACE_NODE_KIND } from './ferna/contract.mjs';
import { TERRA_BURROW_NODE_KIND } from './terra/contract.mjs';
import {
  HYDRA_WORKFLOW_NODE_EXTENSION,
  executeHydraWorkflowNode,
  resolveHydraEmittedPortTypes,
  validateHydraWorkflowNode,
} from './hydra/workflow-node-adapter.mjs';
import {
  FERNA_WORKFLOW_NODE_EXTENSION,
  checkFernaInputCompatibility,
  executeFernaWorkflowNode,
  validateFernaWorkflowNode,
} from './ferna/workflow-node-adapter.mjs';
import {
  TERRA_WORKFLOW_NODE_EXTENSION,
  checkTerraInputCompatibility,
  executeTerraWorkflowNode,
  validateTerraWorkflowNode,
} from './terra/workflow-node-adapter.mjs';

export const ELEMENT_WORKFLOW_EXTENSION_CONTRACT_VERSION = '3.0.0';

export const ELEMENT_WORKFLOW_NODE_EXTENSIONS = Object.freeze({
  [HYDRA_DRIVE_NODE_KIND]: HYDRA_WORKFLOW_NODE_EXTENSION,
  [FERNA_FURNACE_NODE_KIND]: FERNA_WORKFLOW_NODE_EXTENSION,
  [TERRA_BURROW_NODE_KIND]: TERRA_WORKFLOW_NODE_EXTENSION,
});

export const ELEMENT_WORKFLOW_EXTENSION_LIST = Object.freeze([
  HYDRA_WORKFLOW_NODE_EXTENSION,
  FERNA_WORKFLOW_NODE_EXTENSION,
  TERRA_WORKFLOW_NODE_EXTENSION,
]);

export const ELEMENT_WORKFLOW_NODE_KINDS = Object.freeze([
  HYDRA_DRIVE_NODE_KIND,
  FERNA_FURNACE_NODE_KIND,
  TERRA_BURROW_NODE_KIND,
]);

export function getElementWorkflowExtension(nodeKind) {
  if (typeof nodeKind !== 'string') return null;
  return ELEMENT_WORKFLOW_NODE_EXTENSIONS[nodeKind.trim()] || null;
}

export function isElementWorkflowNodeKind(nodeKind) {
  return getElementWorkflowExtension(nodeKind) !== null;
}

export function validateElementWorkflowNode(node) {
  if (!node || typeof node !== 'object') {
    return { valid: false, errors: ['Workflow node must be an object.'], warnings: [], normalizedNode: null };
  }
  const ext = getElementWorkflowExtension(node.kind);
  if (!ext) {
    return {
      valid: false,
      errors: [`Unsupported element workflow node kind "${node.kind || ''}". Expected one of: ${ELEMENT_WORKFLOW_NODE_KINDS.join(', ')}.`],
      warnings: [],
      normalizedNode: null,
    };
  }
  return ext.validateNode(node);
}

export function validateElementWorkflowEdge(sourceNode, targetNode) {
  if (!sourceNode || !targetNode) {
    return { compatible: true, warning: null, sourcePorts: [], targetAccepts: [] };
  }
  const sourceExt = getElementWorkflowExtension(sourceNode.kind);
  const targetExt = getElementWorkflowExtension(targetNode.kind);

  const sourcePorts =
    sourceNode.kind === HYDRA_DRIVE_NODE_KIND
      ? resolveHydraEmittedPortTypes(sourceNode)
      : sourceExt
        ? [...sourceExt.ports.emits]
        : [];
  const targetAccepts = targetExt ? [...targetExt.ports.accepts] : [];

  if (targetExt && typeof targetExt.checkInputCompatibility === 'function') {
    const check = targetExt.checkInputCompatibility(sourceNode, targetNode);
    if (!check.compatible) {
      return {
        compatible: false,
        warning: check.warning,
        sourcePorts,
        targetAccepts,
      };
    }
  }

  if (sourcePorts.length > 0 && targetAccepts.length > 0 && !targetAccepts.includes('any')) {
    const hasOverlap = sourcePorts.some((port) => targetAccepts.includes(port));
    if (!hasOverlap) {
      return {
        compatible: false,
        warning: `Node "${sourceNode.id || '(unnamed)'}" (${sourceNode.kind}) emits [${sourcePorts.join(', ')}] which does not overlap with accepted ports [${targetAccepts.join(', ')}] of "${targetNode.id || '(unnamed)'}" (${targetNode.kind}).`,
        sourcePorts,
        targetAccepts,
      };
    }
  }

  return { compatible: true, warning: null, sourcePorts, targetAccepts };
}

export async function executeElementWorkflowNode(args) {
  const node = args?.node;
  const ext = getElementWorkflowExtension(node?.kind);
  if (!ext) {
    const err = new Error(`Unsupported element workflow node kind "${node?.kind || ''}".`);
    err.code = 'ELEMENT_NODE_KIND_UNSUPPORTED';
    throw err;
  }
  return ext.executeNode(args);
}

export {
  HYDRA_WORKFLOW_NODE_EXTENSION,
  FERNA_WORKFLOW_NODE_EXTENSION,
  TERRA_WORKFLOW_NODE_EXTENSION,
  validateHydraWorkflowNode,
  validateFernaWorkflowNode,
  validateTerraWorkflowNode,
  executeHydraWorkflowNode,
  executeFernaWorkflowNode,
  executeTerraWorkflowNode,
  resolveHydraEmittedPortTypes,
  checkFernaInputCompatibility,
  checkTerraInputCompatibility,
};
