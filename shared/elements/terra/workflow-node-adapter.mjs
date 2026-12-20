/**
 * Terra — Module-Owned Techne Workflow Node Extension & Runtime Adapter.
 *
 * Aligns Terra Burrow runtime/deployment operations (`terra_burrow`) with the
 * canonical ATAX 3.0 Techne Workflow extension contract while preserving strict
 * Terra module ownership, real Burrow action/capability semantics, zero-credential
 * isolation, and typed port compatibility.
 *
 * Runtime-agnostic (Cloudflare Workers + Node + Browser).
 */

import {
  TECHNE_WORKFLOW_BURROW_SPEC,
  TERRA_BURROW_ACTIONS,
  TERRA_BURROW_LIFECYCLE_POLICY,
  TERRA_BURROW_LINK_MODES,
  TERRA_BURROW_NODE_KIND,
  TERRA_BURROW_NODE_OPERATIONS,
  TERRA_COMPATIBLE_INPUT_TYPES,
  TERRA_GRAVITY_ROUTING_POLICY,
  TERRA_SHARD_CATEGORIES,
  validateTerraBurrowNode,
} from './contract.mjs';

export const TERRA_WORKFLOW_EXTENSION_VERSION = '3.0.0';

const SECRET_KEY_RE = /(?:^|_|-)(?:secret|token|password|passwd|api_?key|access_?key|private_?key|client_?secret|service_?role|authorization|cookie|credential|bearer|pat)(?:$|_|-)/i;
const SECRET_VALUE_PATTERNS = [
  /^Bearer\s+\S{10,}/i,
  /^gh[pousr]_[A-Za-z0-9_]{20,}$/,
  /^github_pat_[A-Za-z0-9_]{20,}$/,
  /^sk-[A-Za-z0-9_-]{20,}$/,
  /^eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}$/,
  /^-----BEGIN [A-Z ]*PRIVATE KEY-----/,
];

function isSecretKeyName(key) {
  if (typeof key !== 'string') return false;
  if (/^(?:auth_?reference|secret_?ref|credential_?ref|token_?ref|secret_name)$/i.test(key)) return false;
  return SECRET_KEY_RE.test(key);
}

export function hasForbiddenTerraCredentials(value, seen = new WeakSet()) {
  if (value === null || value === undefined) return false;
  if (typeof value === 'string') {
    const trimmed = value.trim();
    return trimmed.length >= 12 && SECRET_VALUE_PATTERNS.some((re) => re.test(trimmed));
  }
  if (typeof value !== 'object') return false;
  if (seen.has(value)) return false;
  seen.add(value);
  if (Array.isArray(value)) {
    return value.some((item) => hasForbiddenTerraCredentials(item, seen));
  }
  for (const [k, v] of Object.entries(value)) {
    if (isSecretKeyName(k) && v !== null && v !== undefined && String(v).trim() !== '') {
      return true;
    }
    if (hasForbiddenTerraCredentials(v, seen)) return true;
  }
  return false;
}

export const TERRA_WORKFLOW_OPERATION_SPECS = Object.freeze({
  inspect: Object.freeze({
    operation: 'inspect',
    toolName: 'atax_terra_overview',
    httpMethod: 'GET',
    httpPath: '/api/terra/overview',
    burrowAction: null,
    mutating: false,
    requiresBurrowRef: false,
    emits: Object.freeze(['terra_deployment', 'app_url']),
    accepts: Object.freeze(['any', 'brain_context']),
    description: 'Inspect Terra Burrows, live app URLs, deployment shards, and linked ATAX Capabilities.',
  }),
  deploy: Object.freeze({
    operation: 'deploy',
    toolName: 'atax_terra_burrow_upsert',
    httpMethod: 'POST',
    httpPath: '/api/terra/burrows',
    burrowAction: null,
    mutating: true,
    requiresBurrowRef: true,
    emits: Object.freeze(['terra_deployment', 'app_url']),
    accepts: Object.freeze([
      'hydra_asset',
      'hydra_repo',
      'hydra_folder',
      'furnace_output',
      'furnace_artifact',
      'brain_context',
      'capability_output',
      'repo_url',
    ]),
    description: 'Deploy or upsert a Terra Burrow from a Ferna Furnace artifact or deployable Hydra repo/folder.',
  }),
  redeploy: Object.freeze({
    operation: 'redeploy',
    toolName: 'atax_terra_burrow_upsert',
    httpMethod: 'POST',
    httpPath: '/api/terra/burrows/:burrowId/action',
    burrowAction: 'redeploy',
    mutating: true,
    requiresBurrowRef: true,
    emits: Object.freeze(['terra_deployment', 'app_url']),
    accepts: Object.freeze([
      'hydra_asset',
      'hydra_repo',
      'hydra_folder',
      'furnace_output',
      'furnace_artifact',
      'brain_context',
      'capability_output',
      'repo_url',
    ]),
    description: 'Trigger a Burrow redeployment with updated repo or Furnace build output.',
  }),
  health_check: Object.freeze({
    operation: 'health_check',
    toolName: null,
    httpMethod: 'POST',
    httpPath: '/api/terra/burrows/:burrowId/action',
    burrowAction: 'health_check',
    mutating: false,
    requiresBurrowRef: true,
    emits: Object.freeze(['terra_deployment', 'app_url']),
    accepts: Object.freeze(['any', 'terra_deployment', 'brain_context']),
    description: 'Check live runtime health status of a deployed Terra Burrow.',
  }),
  invoke: Object.freeze({
    operation: 'invoke',
    toolName: null,
    httpMethod: 'POST',
    httpPath: '/api/terra/burrows/:burrowId/invoke',
    burrowAction: null,
    mutating: true,
    requiresBurrowRef: true,
    emits: Object.freeze(['terra_deployment', 'app_url']),
    accepts: Object.freeze(['any', 'brain_context', 'capability_output', 'furnace_output', 'hydra_asset']),
    description: 'Invoke a deployed Terra Burrow endpoint or linked ATAX Capability.',
  }),
  restart: Object.freeze({
    operation: 'restart',
    toolName: null,
    httpMethod: 'POST',
    httpPath: '/api/terra/burrows/:burrowId/action',
    burrowAction: 'restart',
    mutating: true,
    requiresBurrowRef: true,
    emits: Object.freeze(['terra_deployment', 'app_url']),
    accepts: Object.freeze(['any', 'brain_context', 'terra_deployment']),
    description: 'Restart a deployed Terra Burrow runtime.',
  }),
  pause: Object.freeze({
    operation: 'pause',
    toolName: null,
    httpMethod: 'POST',
    httpPath: '/api/terra/burrows/:burrowId/action',
    burrowAction: 'pause',
    mutating: true,
    requiresBurrowRef: true,
    emits: Object.freeze(['terra_deployment']),
    accepts: Object.freeze(['any', 'brain_context', 'terra_deployment']),
    description: 'Pause a deployed Terra Burrow runtime.',
  }),
  resume: Object.freeze({
    operation: 'resume',
    toolName: null,
    httpMethod: 'POST',
    httpPath: '/api/terra/burrows/:burrowId/action',
    burrowAction: 'resume',
    mutating: true,
    requiresBurrowRef: true,
    emits: Object.freeze(['terra_deployment', 'app_url']),
    accepts: Object.freeze(['any', 'brain_context', 'terra_deployment']),
    description: 'Resume a paused Terra Burrow runtime.',
  }),
});

export const TERRA_WORKFLOW_PORTS = Object.freeze({
  emits: Object.freeze(['terra_deployment', 'app_url']),
  accepts: Object.freeze([
    'hydra_asset',
    'hydra_repo',
    'hydra_folder',
    'furnace_output',
    'furnace_artifact',
    'brain_context',
    'capability_output',
    'repo_url',
  ]),
  compatibleInputTypes: TERRA_COMPATIBLE_INPUT_TYPES,
});

export function checkTerraInputCompatibility(sourceNode, targetNode) {
  if (!sourceNode || !targetNode) {
    return { compatible: true, warning: null };
  }
  const sourceKind = String(sourceNode.kind || 'capability_endpoint');
  if (sourceKind === 'hydra_drive') {
    const assetKind = String(sourceNode.assetKind || '').trim().toLowerCase();
    const tags = Array.isArray(sourceNode.tags) ? sourceNode.tags.map((t) => String(t).trim().toLowerCase()) : [];
    if (assetKind === 'media' || (tags.includes('media') && !tags.includes('repo') && !tags.includes('folder'))) {
      return {
        compatible: false,
        warning: `Hydra node "${sourceNode.id}" outputs a media asset which is not directly deployable to Terra Burrow "${targetNode.id}". Select a repo/folder or route through a Ferna Furnace first.`,
      };
    }
  }
  return { compatible: true, warning: null };
}

export function validateTerraWorkflowNode(node) {
  const base = validateTerraBurrowNode(node);
  const errors = [...base.errors];
  const warnings = [];
  if (!node || typeof node !== 'object') {
    return { valid: false, errors, warnings, normalizedNode: null };
  }

  const id = typeof node.id === 'string' && node.id.trim() ? node.id.trim() : '(unnamed)';
  if (hasForbiddenTerraCredentials(node)) {
    errors.push(`Terra Burrow node "${id}" contains forbidden raw credential fields or secret tokens.`);
  }

  const op = typeof node.operation === 'string' && node.operation.trim()
    ? node.operation.trim().toLowerCase()
    : 'deploy';

  const appUrl = typeof node.appUrl === 'string' ? node.appUrl.trim() : '';
  if (appUrl && !/^https?:\/\//i.test(appUrl)) {
    errors.push(`Terra Burrow node "${id}" appUrl must start with http:// or https://.`);
  }

  const coreRepoUrl = typeof node.coreRepoUrl === 'string' ? node.coreRepoUrl.trim() : '';
  if (coreRepoUrl && !/^https?:\/\//i.test(coreRepoUrl)) {
    errors.push(`Terra Burrow node "${id}" coreRepoUrl must start with http:// or https://.`);
  }

  if (node.linkMode !== undefined && node.linkMode !== null && String(node.linkMode).trim() !== '') {
    const lm = String(node.linkMode).trim().toLowerCase();
    if (!TERRA_BURROW_LINK_MODES.includes(lm)) {
      errors.push(
        `Terra Burrow node "${id}" has invalid linkMode "${node.linkMode}". Expected one of: ${TERRA_BURROW_LINK_MODES.join(', ')}.`,
      );
    }
  }

  if (node.endpointPath !== undefined && node.endpointPath !== null && String(node.endpointPath).trim() !== '') {
    const ep = String(node.endpointPath).trim();
    if (!ep.startsWith('/')) {
      errors.push(`Terra Burrow node "${id}" endpointPath must start with "/".`);
    }
  }

  const burrowRefLower = String(node.burrowId || node.burrowName || '').trim().toLowerCase();
  if (op === 'pause' && (burrowRefLower === TECHNE_WORKFLOW_BURROW_SPEC.slug || burrowRefLower === TECHNE_WORKFLOW_BURROW_SPEC.name.toLowerCase())) {
    errors.push(
      `Terra Burrow node "${id}" cannot pause the persistent Terra-managed Techne Burrow ("${TECHNE_WORKFLOW_BURROW_SPEC.slug}"). Techne remains the canonical Workflow executor.`,
    );
  }

  const normalizedNode = {
    ...node,
    kind: TERRA_BURROW_NODE_KIND,
    operation: op,
    burrowId: node.burrowId || null,
    burrowName: node.burrowName || null,
    burrowAction: TERRA_WORKFLOW_OPERATION_SPECS[op]?.burrowAction || null,
    routingEngine: 'gravity',
  };

  return {
    valid: errors.length === 0,
    errors,
    warnings,
    normalizedNode,
  };
}

export async function executeTerraWorkflowNode({
  node,
  nodeInput = {},
  principal = null,
  context = null,
  terraBurrowExecutor = null,
  invokeTool = null,
  redactSecrets = (v) => v,
}) {
  const runtimeOp = String(node?.operation || nodeInput?.operation || 'deploy').trim().toLowerCase();
  const burrowId = node?.burrowId || nodeInput?.burrowId || null;
  const burrowName = node?.burrowName || nodeInput?.burrowName || null;
  const sourceAsset = nodeInput?.assetHandle || nodeInput?.asset || null;
  const furnaceOutput = nodeInput?.furnaceOutput || null;
  const brainContext = nodeInput?.brainContext || nodeInput?.context || null;
  const coreRepoUrl =
    nodeInput?.coreRepoUrl || node?.coreRepoUrl || furnaceOutput?.repoRef || sourceAsset?.primaryUrl || null;
  const furnaceId = nodeInput?.furnaceId || node?.furnaceId || furnaceOutput?.furnaceId || null;
  const endpointPath = nodeInput?.endpointPath || node?.endpointPath || null;
  const linkMode = nodeInput?.linkMode || node?.linkMode || null;

  const runtimeValidation = validateTerraWorkflowNode({
    id: node?.id,
    operation: runtimeOp,
    burrowId,
    burrowName,
    appUrl: nodeInput?.appUrl || node?.appUrl,
    coreRepoUrl: coreRepoUrl || undefined,
    endpointPath: endpointPath || undefined,
    linkMode: linkMode || undefined,
    ...(hasForbiddenTerraCredentials(nodeInput) ? nodeInput : {}),
  });
  if (!runtimeValidation.valid) {
    const err = new Error(runtimeValidation.errors.join(' '));
    err.code = 'TERRA_NODE_INVALID';
    throw err;
  }

  const spec = TERRA_WORKFLOW_OPERATION_SPECS[runtimeOp];
  const payload = {
    burrowId,
    burrowName,
    operation: runtimeOp,
    burrowAction: spec?.burrowAction || null,
    routingEngine: 'gravity',
    gravityPolicy: TERRA_GRAVITY_ROUTING_POLICY,
    lifecyclePolicy: TERRA_BURROW_LIFECYCLE_POLICY,
    sourceAsset,
    furnaceOutput,
    coreRepoUrl,
    furnaceId,
    endpointPath,
    linkMode,
    brainContext,
    principal,
    context,
  };

  let rawResult;
  if (typeof terraBurrowExecutor === 'function') {
    rawResult = await terraBurrowExecutor(payload);
  } else if (runtimeOp === 'inspect' && typeof invokeTool === 'function') {
    rawResult = await invokeTool('atax_terra_overview', {});
  } else if (runtimeOp === 'deploy' || runtimeOp === 'redeploy') {
    const error = new Error('Terra deployment requires a provider executor; creating a Burrow record alone is not a deployment.');
    error.code = 'TERRA_DEPLOY_EXECUTOR_UNAVAILABLE';
    throw error;
  } else {
    const error = new Error('Terra operation "' + runtimeOp + '" has no configured executor; refusing to fabricate a successful Burrow state.');
    error.code = 'TERRA_EXECUTOR_UNAVAILABLE';
    throw error;
  }

  const resolvedBurrowId = rawResult?.burrowId || rawResult?.burrow?.id || rawResult?.id || burrowId || burrowName;
  const resolvedAppUrl = rawResult?.appUrl || rawResult?.burrow?.appUrl || node?.appUrl || null;
  const resolvedStatus = rawResult?.status || rawResult?.burrow?.status || 'unknown';

  return redactSecrets({
    ...rawResult,
    nodeKind: TERRA_BURROW_NODE_KIND,
    moduleId: 'terra',
    burrowId: resolvedBurrowId,
    operation: runtimeOp,
    terraDeployment: {
      kind: 'terra_deployment',
      burrowId: resolvedBurrowId,
      operation: runtimeOp,
      action: spec?.burrowAction || null,
      deployedFrom: rawResult?.deployedFrom || furnaceOutput?.artifactRef || coreRepoUrl || sourceAsset?.logicalPath || null,
      appUrl: resolvedAppUrl,
      status: resolvedStatus,
      endpointPath,
    },
  });
}

export const TERRA_WORKFLOW_NODE_EXTENSION = Object.freeze({
  contractVersion: TERRA_WORKFLOW_EXTENSION_VERSION,
  moduleId: 'terra',
  category: 'terra',
  displayName: 'Terra',
  unitName: 'Burrow',
  nodeKind: TERRA_BURROW_NODE_KIND,
  categories: TERRA_SHARD_CATEGORIES,
  operations: TERRA_BURROW_NODE_OPERATIONS,
  burrowActions: TERRA_BURROW_ACTIONS,
  linkModes: TERRA_BURROW_LINK_MODES,
  operationSpecs: TERRA_WORKFLOW_OPERATION_SPECS,
  ports: TERRA_WORKFLOW_PORTS,
  routingEngine: 'gravity',
  gravityPolicy: TERRA_GRAVITY_ROUTING_POLICY,
  lifecyclePolicy: TERRA_BURROW_LIFECYCLE_POLICY,
  techneBurrowSpec: TECHNE_WORKFLOW_BURROW_SPEC,
  checkInputCompatibility: checkTerraInputCompatibility,
  validateNode: validateTerraWorkflowNode,
  executeNode: executeTerraWorkflowNode,
});
