/**
 * Ferna — Module-Owned Techne Workflow Node Extension & Runtime Adapter.
 *
 * Aligns Ferna Furnace build/compute/script operations (`ferna_furnace`) with
 * the canonical ATAX 3.0 Techne Workflow extension contract while preserving
 * strict Ferna module ownership, FMRL last-resort routing policy, zero-credential
 * isolation, and typed port compatibility.
 *
 * Runtime-agnostic (Cloudflare Workers + Node + Browser).
 */

import {
  FERNA_COMPATIBLE_INPUT_TYPES,
  FERNA_FMRL_POLICY,
  FERNA_FURNACE_NODE_KIND,
  FERNA_FURNACE_NODE_OPERATIONS,
  FERNA_GRAVITY_ROUTING_POLICY,
  FERNA_SHARD_CATEGORIES,
  FERNA_STACK_PROFILES,
  validateFernaFurnaceNode,
} from './contract.mjs';
import { evaluateGravityHardExclusions } from '../../gravity-policy.mjs';

export const FERNA_WORKFLOW_EXTENSION_VERSION = '3.0.0';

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

export function hasForbiddenFernaCredentials(value, seen = new WeakSet()) {
  if (value === null || value === undefined) return false;
  if (typeof value === 'string') {
    const trimmed = value.trim();
    return trimmed.length >= 12 && SECRET_VALUE_PATTERNS.some((re) => re.test(trimmed));
  }
  if (typeof value !== 'object') return false;
  if (seen.has(value)) return false;
  seen.add(value);
  if (Array.isArray(value)) {
    return value.some((item) => hasForbiddenFernaCredentials(item, seen));
  }
  for (const [k, v] of Object.entries(value)) {
    if (isSecretKeyName(k) && v !== null && v !== undefined && String(v).trim() !== '') {
      return true;
    }
    if (hasForbiddenFernaCredentials(v, seen)) return true;
  }
  return false;
}

export const FERNA_WORKFLOW_OPERATION_SPECS = Object.freeze({
  inspect: Object.freeze({
    operation: 'inspect',
    toolName: 'atax_ferna_overview',
    httpMethod: 'GET',
    httpPath: '/api/ferna/overview',
    mutating: false,
    requiresFurnaceRef: false,
    emits: Object.freeze(['furnace_output']),
    accepts: Object.freeze(['any', 'brain_context']),
    description: 'Inspect Ferna Furnaces, attached CI/container/worker shards, and consolidated compute capacity.',
  }),
  attach_repo: Object.freeze({
    operation: 'attach_repo',
    toolName: 'atax_ferna_furnace_upsert',
    httpMethod: 'PATCH',
    httpPath: '/api/ferna/furnaces/:furnaceId',
    mutating: true,
    requiresFurnaceRef: true,
    emits: Object.freeze(['furnace_output', 'repo_ref']),
    accepts: Object.freeze(['hydra_asset', 'hydra_repo', 'hydra_folder', 'repo_url', 'brain_context']),
    description: 'Attach or swap a repository URL and branch onto a Ferna Furnace.',
  }),
  run: Object.freeze({
    operation: 'run',
    toolName: null,
    httpMethod: 'POST',
    httpPath: '/api/ferna/furnaces/:furnaceId/run',
    mutating: true,
    requiresFurnaceRef: true,
    emits: Object.freeze(['furnace_output', 'furnace_artifact', 'repo_ref']),
    accepts: Object.freeze([
      'hydra_asset',
      'hydra_repo',
      'hydra_folder',
      'hydra_file',
      'hydra_script',
      'brain_context',
      'capability_output',
      'script_output',
      'repo_url',
    ]),
    description: 'Execute a general development/compute command inside a Furnace routed by Gravity.',
  }),
  build: Object.freeze({
    operation: 'build',
    toolName: null,
    httpMethod: 'POST',
    httpPath: '/api/ferna/furnaces/:furnaceId/build',
    mutating: true,
    requiresFurnaceRef: true,
    emits: Object.freeze(['furnace_output', 'furnace_artifact', 'repo_ref']),
    accepts: Object.freeze(['hydra_asset', 'hydra_repo', 'hydra_folder', 'brain_context', 'capability_output', 'repo_url']),
    description: 'Build/compile an attached repository or Hydra folder inside a Furnace and emit a deployable artifact reference.',
  }),
  exec_script: Object.freeze({
    operation: 'exec_script',
    toolName: null,
    httpMethod: 'POST',
    httpPath: '/api/ferna/furnaces/:furnaceId/exec-script',
    mutating: true,
    requiresFurnaceRef: true,
    emits: Object.freeze(['furnace_output', 'furnace_artifact']),
    accepts: Object.freeze(['hydra_asset', 'hydra_script', 'hydra_file', 'brain_context', 'script_output', 'capability_output']),
    description: 'Execute a script from inline scriptContent or an upstream Hydra script asset inside a Furnace.',
  }),
});

export const FERNA_WORKFLOW_PORTS = Object.freeze({
  emits: Object.freeze(['furnace_output', 'furnace_artifact', 'repo_ref']),
  accepts: Object.freeze([
    'hydra_asset',
    'hydra_repo',
    'hydra_folder',
    'hydra_file',
    'hydra_script',
    'brain_context',
    'capability_output',
    'script_output',
    'repo_url',
  ]),
  compatibleInputTypes: FERNA_COMPATIBLE_INPUT_TYPES,
});

const VALID_STACK_PROFILE_IDS = new Set(FERNA_STACK_PROFILES.map((p) => p.id));

export function checkFernaInputCompatibility(sourceNode, targetNode) {
  if (!sourceNode || !targetNode) {
    return { compatible: true, warning: null };
  }
  const sourceKind = String(sourceNode.kind || 'capability_endpoint');
  const targetOp = String(targetNode.operation || 'run').trim().toLowerCase();

  if (sourceKind === 'hydra_drive') {
    const assetKind = String(sourceNode.assetKind || '').trim().toLowerCase();
    const tags = Array.isArray(sourceNode.tags) ? sourceNode.tags.map((t) => String(t).trim().toLowerCase()) : [];
    const isMediaOnly =
      assetKind === 'media' || (tags.includes('media') && !tags.includes('repo') && !tags.includes('folder') && !tags.includes('script'));
    if (isMediaOnly && (targetOp === 'build' || targetOp === 'attach_repo' || targetOp === 'exec_script')) {
      return {
        compatible: false,
        warning: `Hydra node "${sourceNode.id}" outputs a media asset which is not a valid source for Ferna Furnace "${targetNode.id}" operation "${targetOp}". Provide a repo, folder, or script asset.`,
      };
    }
  }

  if (sourceKind === 'terra_burrow' && targetOp === 'attach_repo') {
    return {
      compatible: false,
      warning: `Terra Burrow "${sourceNode.id}" emits deployment URLs rather than a git repository for Ferna Furnace "${targetNode.id}" attach_repo.`,
    };
  }

  return { compatible: true, warning: null };
}

export function validateFernaWorkflowNode(node) {
  const base = validateFernaFurnaceNode(node);
  const errors = [...base.errors];
  const warnings = [];
  if (!node || typeof node !== 'object') {
    return { valid: false, errors, warnings, normalizedNode: null };
  }

  const id = typeof node.id === 'string' && node.id.trim() ? node.id.trim() : '(unnamed)';
  if (hasForbiddenFernaCredentials(node)) {
    errors.push(`Ferna Furnace node "${id}" contains forbidden raw credential fields or secret tokens.`);
  }

  const op = typeof node.operation === 'string' && node.operation.trim()
    ? node.operation.trim().toLowerCase()
    : 'run';

  const repoUrl = typeof node.repoUrl === 'string' ? node.repoUrl.trim() : '';
  if (repoUrl && !/^https?:\/\//i.test(repoUrl)) {
    errors.push(`Ferna Furnace node "${id}" repoUrl must start with http:// or https://.`);
  }

  if (node.stackProfile !== undefined && node.stackProfile !== null && String(node.stackProfile).trim() !== '') {
    const sp = String(node.stackProfile).trim().toLowerCase();
    if (!VALID_STACK_PROFILE_IDS.has(sp)) {
      errors.push(
        `Ferna Furnace node "${id}" has unsupported stackProfile "${node.stackProfile}". Expected one of: ${Array.from(VALID_STACK_PROFILE_IDS).join(', ')}.`,
      );
    }
  }

  const bindings = node.inputBindings && typeof node.inputBindings === 'object' ? node.inputBindings : {};
  if (op === 'exec_script' && !node.scriptContent && !node.command && !bindings.scriptContent && !bindings.assetHandle && !bindings.asset) {
    warnings.push(
      `Ferna Furnace node "${id}" operation "exec_script" has no static scriptContent/command or upstream asset binding.`,
    );
  }

  if (node.useFmrlFallback === true || node.provider === 'fmrl_bridge' || node.provider === 'fmrl_disposable_public_bridge') {
    const gate = evaluateGravityHardExclusions({
      domain: 'ferna_furnace',
      provider: 'fmrl_disposable_public_bridge',
      furnaceContext: true,
      userApprovedFmrlFallback: node.userApprovedFmrlFallback === true,
      explicitUserApproval: node.explicitUserApproval === true,
      primaryProvidersExhausted: node.primaryProvidersExhausted === true,
      repository: String(node.repository || repoUrl || ''),
    });
    if (!gate.allowed) {
      errors.push(`Ferna Furnace node "${id}": ${gate.reason}`);
    }
  }

  const normalizedNode = {
    ...node,
    kind: FERNA_FURNACE_NODE_KIND,
    operation: op,
    furnaceId: node.furnaceId || null,
    furnaceName: node.furnaceName || null,
    repoBranch: typeof node.repoBranch === 'string' && node.repoBranch.trim() ? node.repoBranch.trim() : 'main',
    routingEngine: 'gravity',
    fmrlPolicy: FERNA_FMRL_POLICY.disposablePublicBridgePolicy,
  };

  return {
    valid: errors.length === 0,
    errors,
    warnings,
    normalizedNode,
  };
}

export async function executeFernaWorkflowNode({
  node,
  nodeInput = {},
  principal = null,
  context = null,
  fernaFurnaceExecutor = null,
  invokeTool = null,
  redactSecrets = (v) => v,
}) {
  const runtimeOp = String(node?.operation || nodeInput?.operation || 'run').trim().toLowerCase();
  const furnaceId = node?.furnaceId || nodeInput?.furnaceId || null;
  const furnaceName = node?.furnaceName || nodeInput?.furnaceName || null;
  const attachedAsset = nodeInput?.assetHandle || nodeInput?.asset || null;
  const brainContext = nodeInput?.brainContext || nodeInput?.context || null;
  const repoUrl = nodeInput?.repoUrl || node?.repoUrl || attachedAsset?.primaryUrl || null;
  const repoBranch = nodeInput?.repoBranch || node?.repoBranch || 'main';
  const scriptContent = nodeInput?.scriptContent || node?.scriptContent || attachedAsset?.contentText || null;
  const command = nodeInput?.command || node?.command || null;

  const runtimeValidation = validateFernaWorkflowNode({
    id: node?.id,
    operation: runtimeOp,
    furnaceId,
    furnaceName,
    repoUrl: repoUrl || undefined,
    stackProfile: nodeInput?.stackProfile || node?.stackProfile,
    ...(hasForbiddenFernaCredentials(nodeInput) ? nodeInput : {}),
  });
  if (!runtimeValidation.valid) {
    const err = new Error(runtimeValidation.errors.join(' '));
    err.code = 'FERNA_NODE_INVALID';
    throw err;
  }

  const payload = {
    furnaceId,
    furnaceName,
    operation: runtimeOp,
    attachedAsset,
    repoUrl,
    repoBranch,
    scriptContent,
    command,
    brainContext,
    routingEngine: 'gravity',
    gravityPolicy: FERNA_GRAVITY_ROUTING_POLICY,
    ciPreferenceOrder: FERNA_FMRL_POLICY.ciPreferenceOrder,
    principal,
    context,
  };

  let rawResult;
  if (typeof fernaFurnaceExecutor === 'function') {
    rawResult = await fernaFurnaceExecutor(payload);
  } else if (runtimeOp === 'inspect' && typeof invokeTool === 'function') {
    rawResult = await invokeTool('atax_ferna_overview', {});
  } else if (runtimeOp === 'attach_repo' && (furnaceName || furnaceId) && typeof invokeTool === 'function') {
    rawResult = await invokeTool('atax_ferna_furnace_upsert', {
      ...(furnaceId ? { id: furnaceId } : {}),
      name: furnaceName || furnaceId,
      ...(repoUrl ? { attachedRepoUrl: repoUrl } : {}),
      attachedRepoBranch: repoBranch,
    });
  } else {
    const error = new Error('Ferna operation "' + runtimeOp + '" has no configured executor; refusing to fabricate a successful Furnace artifact.');
    error.code = 'FERNA_EXECUTOR_UNAVAILABLE';
    throw error;
  }

  const resolvedFurnaceId = rawResult?.furnaceId || rawResult?.furnace?.id || rawResult?.id || furnaceId || furnaceName;
  return redactSecrets({
    ...rawResult,
    nodeKind: FERNA_FURNACE_NODE_KIND,
    moduleId: 'ferna',
    furnaceId: resolvedFurnaceId,
    operation: runtimeOp,
    furnaceOutput: {
      kind: 'furnace_output',
      furnaceId: resolvedFurnaceId,
      operation: runtimeOp,
      artifactRef: rawResult?.artifactRef || null,
      repoRef: rawResult?.repoRef || repoUrl || null,
      attachedAsset,
    },
  });
}

export const FERNA_WORKFLOW_NODE_EXTENSION = Object.freeze({
  contractVersion: FERNA_WORKFLOW_EXTENSION_VERSION,
  moduleId: 'ferna',
  category: 'ferna',
  displayName: 'Ferna',
  unitName: 'Furnace',
  nodeKind: FERNA_FURNACE_NODE_KIND,
  categories: FERNA_SHARD_CATEGORIES,
  operations: FERNA_FURNACE_NODE_OPERATIONS,
  operationSpecs: FERNA_WORKFLOW_OPERATION_SPECS,
  ports: FERNA_WORKFLOW_PORTS,
  routingEngine: 'gravity',
  gravityPolicy: FERNA_GRAVITY_ROUTING_POLICY,
  policy: FERNA_FMRL_POLICY,
  checkInputCompatibility: checkFernaInputCompatibility,
  validateNode: validateFernaWorkflowNode,
  executeNode: executeFernaWorkflowNode,
});
