/**
 * Shared runtime-agnostic contract for the ATAX 3.0 Neura Workflow Node Category.
 *
 * Neura combines four distinct, composable capabilities:
 *  1. neura_brain_context  — Brain selection, focal viewport, memory, and bounded context hydration
 *  2. neura_model_rank     — Intelligence Spec / model ranking & selection (STRICTLY distinct from inference)
 *  3. neura_llm_inference  — Bounded LLM inference execution (explicit, upstream-selected, or policy-routed)
 *  4. neura_intelligence   — Optional composed Brain-plus-model Intelligence operation
 *
 * Runtime-agnostic (Cloudflare Workers + Node + Browser).
 * Does NOT modify Techne core; designed to plug into Techne Workflow registries cleanly.
 */

import {
  containsEmbeddedCredentials,
  redactSecretFields,
} from '../capability-workflow-contract.mjs';
import {
  GRAVITY_CONTRACT_VERSION,
  GRAVITY_DOMAIN_PROFILE_IDS,
  GRAVITY_HARD_EXCLUSIONS,
  resolveGravityRoutingProfile,
} from '../gravity-policy.mjs';

export const NEURA_NODE_CATEGORY = 'neura';

const NEURA_RESOLVED_GRAVITY = resolveGravityRoutingProfile('neura_inference');

export const NEURA_GRAVITY_ROUTING_POLICY = Object.freeze({
  engine: 'gravity',
  contractVersion: GRAVITY_CONTRACT_VERSION,
  gravityDomain: NEURA_RESOLVED_GRAVITY.gravityDomain,
  gravityProfileId: GRAVITY_DOMAIN_PROFILE_IDS.neura_inference,
  intelligenceProfileId: GRAVITY_DOMAIN_PROFILE_IDS.neura_intelligence,
  domain: 'neura_inference',
  element: 'neura',
  unitName: 'Intelligence',
  hardExclusions: GRAVITY_HARD_EXCLUSIONS,
  profile: NEURA_RESOLVED_GRAVITY.profile,
});

export const NEURA_BRAIN_CONTEXT_NODE_KIND = 'neura_brain_context';
export const NEURA_MODEL_RANK_NODE_KIND = 'neura_model_rank';
export const NEURA_LLM_INFERENCE_NODE_KIND = 'neura_llm_inference';
export const NEURA_INTELLIGENCE_NODE_KIND = 'neura_intelligence';

export const NEURA_WORKFLOW_NODE_KINDS = Object.freeze([
  NEURA_BRAIN_CONTEXT_NODE_KIND,
  NEURA_MODEL_RANK_NODE_KIND,
  NEURA_LLM_INFERENCE_NODE_KIND,
  NEURA_INTELLIGENCE_NODE_KIND,
]);

export const NEURA_BRAIN_CONTEXT_OPERATIONS = Object.freeze([
  'select_brain',
  'get_context',
  'viewport',
  'search_memory',
  'store_memory',
]);

export const NEURA_MODEL_RANK_OPERATIONS = Object.freeze([
  'rank_models',
  'select_model',
  'list_models',
  'list_providers',
  'discover_models',
  'verify_readiness',
]);

export const NEURA_LLM_INFERENCE_OPERATIONS = Object.freeze([
  'infer',
]);

export const NEURA_INTELLIGENCE_OPERATIONS = Object.freeze([
  'compose',
  'delegated_prompt',
]);

export const NEURA_BRAIN_SELECTION_MODES = Object.freeze([
  'explicit',
  'policy',
]);

export const NEURA_MODEL_SELECTION_MODES = Object.freeze([
  'explicit',
  'policy',
  'upstream_selection',
]);

export const NEURA_SCORE_DIMENSIONS = Object.freeze([
  'reasoning',
  'planning',
  'tool_use',
  'context',
  'execution',
]);

export const NEURA_LIMITS = Object.freeze({
  MIN_CONTEXT_CHARS: 1000,
  DEFAULT_CONTEXT_CHARS: 12000,
  MAX_CONTEXT_CHARS: 60000,
  DEFAULT_COMPOSED_CONTEXT_CHARS: 8000,
  MAX_COMPOSED_CONTEXT_CHARS: 24000,
  MAX_PROMPT_CHARS: 32000,
  MAX_COMPOSED_PROMPT_CHARS: 12000,
  MAX_SYSTEM_CHARS: 8192,
  MIN_MAX_TOKENS: 1,
  DEFAULT_MAX_TOKENS: 1024,
  MAX_TOKENS: 8192,
  MIN_COMPOSED_MAX_TOKENS: 64,
  DEFAULT_COMPOSED_MAX_TOKENS: 1024,
  MAX_COMPOSED_MAX_TOKENS: 2048,
  MAX_OUTPUT_CHARS: 32000,
  MAX_RANKED_CANDIDATES: 50,
  DEFAULT_RANKED_CANDIDATES: 10,
  MAX_MEMORY_LIMIT: 50,
  DEFAULT_MEMORY_LIMIT: 20,
  MAX_VIEWPORT_NEIGHBORS: 10,
  DEFAULT_VIEWPORT_NEIGHBORS: 6,
});

export const NEURA_ERROR_CODES = Object.freeze({
  NODE_INVALID: 'NEURA_NODE_INVALID',
  PERMISSION_DENIED: 'NEURA_PERMISSION_DENIED',
  BRAIN_SCOPE_REQUIRED: 'NEURA_BRAIN_SCOPE_REQUIRED',
  BRAIN_NOT_FOUND: 'NEURA_BRAIN_NOT_FOUND',
  NO_ELIGIBLE_MODEL: 'NEURA_NO_ELIGIBLE_MODEL',
  NO_VERIFIED_MODEL: 'NEURA_NO_VERIFIED_MODEL',
  INFERENCE_UNAVAILABLE: 'NEURA_INFERENCE_UNAVAILABLE',
  INFERENCE_FAILED: 'NEURA_INFERENCE_FAILED',
  CONTEXT_BOUND_EXCEEDED: 'NEURA_CONTEXT_BOUND_EXCEEDED',
  SECRET_DETECTED: 'NEURA_SECRET_DETECTED',
  CROSS_MODULE_INPUT_INVALID: 'NEURA_CROSS_MODULE_INPUT_INVALID',
  RANK_INFERENCE_BOUNDARY_VIOLATION: 'NEURA_RANK_INFERENCE_BOUNDARY_VIOLATION',
});

export const NEURA_NODE_PERMISSIONS = Object.freeze({
  [`${NEURA_BRAIN_CONTEXT_NODE_KIND}:select_brain`]: Object.freeze({
    scope: 'atax:read',
    requiresOwnerPrincipal: false,
    invokesInference: false,
    mutatesState: false,
    backingApis: Object.freeze(['atax_session_brain_options', 'listWorkingBrains', 'getWorkingBrain']),
  }),
  [`${NEURA_BRAIN_CONTEXT_NODE_KIND}:get_context`]: Object.freeze({
    scope: 'atax:read',
    requiresOwnerPrincipal: false,
    invokesInference: false,
    mutatesState: false,
    backingApis: Object.freeze(['atax_context_get', 'retrieveContext']),
  }),
  [`${NEURA_BRAIN_CONTEXT_NODE_KIND}:viewport`]: Object.freeze({
    scope: 'atax:read',
    requiresOwnerPrincipal: false,
    invokesInference: false,
    mutatesState: false,
    backingApis: Object.freeze(['atax_brain_viewport_get', 'getWorkingBrainViewport']),
  }),
  [`${NEURA_BRAIN_CONTEXT_NODE_KIND}:search_memory`]: Object.freeze({
    scope: 'atax:read',
    requiresOwnerPrincipal: false,
    invokesInference: false,
    mutatesState: false,
    backingApis: Object.freeze(['atax_domain_space_roam', 'atax_context_get']),
  }),
  [`${NEURA_BRAIN_CONTEXT_NODE_KIND}:store_memory`]: Object.freeze({
    scope: 'atax:write',
    requiresOwnerPrincipal: false,
    invokesInference: false,
    mutatesState: true,
    backingApis: Object.freeze(['atax_domain_space_memory_store']),
  }),
  [`${NEURA_MODEL_RANK_NODE_KIND}:rank_models`]: Object.freeze({
    scope: 'atax:read',
    requiresOwnerPrincipal: false,
    invokesInference: false,
    mutatesState: false,
    backingApis: Object.freeze(['atax_intelligence_models', 'atax_inference_providers', 'rankIntelligenceCandidates', 'intelligenceFit']),
  }),
  [`${NEURA_MODEL_RANK_NODE_KIND}:select_model`]: Object.freeze({
    scope: 'atax:read',
    requiresOwnerPrincipal: false,
    invokesInference: false,
    mutatesState: false,
    backingApis: Object.freeze(['atax_intelligence_models', 'atax_inference_providers', 'rankIntelligenceCandidates', 'intelligenceFit']),
  }),
  [`${NEURA_MODEL_RANK_NODE_KIND}:list_models`]: Object.freeze({
    scope: 'atax:read',
    requiresOwnerPrincipal: false,
    invokesInference: false,
    mutatesState: false,
    backingApis: Object.freeze(['atax_intelligence_models']),
  }),
  [`${NEURA_MODEL_RANK_NODE_KIND}:list_providers`]: Object.freeze({
    scope: 'atax:read',
    requiresOwnerPrincipal: false,
    invokesInference: false,
    mutatesState: false,
    backingApis: Object.freeze(['atax_inference_providers', 'listInferenceProviders']),
  }),
  [`${NEURA_MODEL_RANK_NODE_KIND}:discover_models`]: Object.freeze({
    scope: 'atax:read',
    requiresOwnerPrincipal: true,
    invokesInference: false,
    mutatesState: false,
    backingApis: Object.freeze(['listInferenceModels', 'discoverLiveProviderModels']),
  }),
  [`${NEURA_MODEL_RANK_NODE_KIND}:verify_readiness`]: Object.freeze({
    scope: 'atax:write',
    requiresOwnerPrincipal: true,
    invokesInference: true,
    mutatesState: true,
    backingApis: Object.freeze(['atax_inference_models_test', 'runModelReadinessTest']),
  }),
  [`${NEURA_LLM_INFERENCE_NODE_KIND}:infer`]: Object.freeze({
    scope: 'atax:write',
    requiresOwnerPrincipal: true,
    invokesInference: true,
    mutatesState: false,
    backingApis: Object.freeze(['atax_inference_execute', 'executeWeightedInference']),
  }),
  [`${NEURA_INTELLIGENCE_NODE_KIND}:compose`]: Object.freeze({
    scope: 'atax:write',
    requiresOwnerPrincipal: true,
    invokesInference: true,
    mutatesState: false,
    backingApis: Object.freeze(['atax_context_get', 'rankIntelligenceCandidates', 'atax_inference_execute']),
  }),
  [`${NEURA_INTELLIGENCE_NODE_KIND}:delegated_prompt`]: Object.freeze({
    scope: 'atax:write',
    requiresOwnerPrincipal: true,
    invokesInference: true,
    mutatesState: false,
    backingApis: Object.freeze(['atax_context_prompt', 'executeDelegatedPrompt']),
  }),
});

export const NEURA_CROSS_MODULE_INPUT_TYPES = Object.freeze([
  // Techne
  'workflow_input',
  'capability_output',
  'script_output',
  'eval_output',
  // Hydra
  'hydra_asset',
  'hydra_repo',
  'hydra_folder',
  'hydra_file',
  'hydra_script',
  'hydra_document',
  // Ferna
  'furnace_output',
  'furnace_artifact',
  'repo_ref',
  // Terra
  'terra_deployment',
  'app_url',
  // Agora
  'agora_message',
  'agora_event',
  'agora_thread',
  'agora_channel',
  // Neura
  'brain_context',
  'context_bundle',
  'neura_brain_context',
  'neura_provider_discovery',
  'neura_readiness_report',
  'neura_model_selection',
  'neura_model_ranking',
  'neura_inference_result',
  'neura_intelligence_result',
  'any',
]);

export const NEURA_NODE_PORT_COMPATIBILITY = Object.freeze({
  [NEURA_BRAIN_CONTEXT_NODE_KIND]: Object.freeze({
    category: NEURA_NODE_CATEGORY,
    emits: Object.freeze(['neura_brain_context', 'brain_context', 'context_bundle']),
    accepts: NEURA_CROSS_MODULE_INPUT_TYPES,
  }),
  [NEURA_MODEL_RANK_NODE_KIND]: Object.freeze({
    category: NEURA_NODE_CATEGORY,
    emits: Object.freeze(['neura_provider_discovery', 'neura_readiness_report', 'neura_model_selection', 'neura_model_ranking']),
    accepts: NEURA_CROSS_MODULE_INPUT_TYPES,
  }),
  [NEURA_LLM_INFERENCE_NODE_KIND]: Object.freeze({
    category: NEURA_NODE_CATEGORY,
    emits: Object.freeze(['neura_inference_result', 'text_output', 'structured_output']),
    accepts: NEURA_CROSS_MODULE_INPUT_TYPES,
  }),
  [NEURA_INTELLIGENCE_NODE_KIND]: Object.freeze({
    category: NEURA_NODE_CATEGORY,
    emits: Object.freeze(['neura_intelligence_result', 'neura_inference_result', 'text_output', 'structured_output']),
    accepts: NEURA_CROSS_MODULE_INPUT_TYPES,
  }),
});

export const NEURA_NODE_CATALOG = Object.freeze([
  Object.freeze({
    kind: NEURA_BRAIN_CONTEXT_NODE_KIND,
    category: NEURA_NODE_CATEGORY,
    label: 'Neura Brain & Context',
    description: 'Select a Working Brain (explicitly or by policy), inspect focal viewport, hydrate bounded 64D semantic context, or read/write scoped Brain memory.',
    operations: NEURA_BRAIN_CONTEXT_OPERATIONS,
    selectionModes: NEURA_BRAIN_SELECTION_MODES,
    emits: NEURA_NODE_PORT_COMPATIBILITY[NEURA_BRAIN_CONTEXT_NODE_KIND].emits,
    accepts: NEURA_NODE_PORT_COMPATIBILITY[NEURA_BRAIN_CONTEXT_NODE_KIND].accepts,
  }),
  Object.freeze({
    kind: NEURA_MODEL_RANK_NODE_KIND,
    category: NEURA_NODE_CATEGORY,
    label: 'Neura Intelligence Spec & Model Ranker',
    description: 'Deterministically rank and select eligible inference models against a multi-dimensional Intelligence Spec without invoking LLM inference.',
    operations: NEURA_MODEL_RANK_OPERATIONS,
    selectionModes: Object.freeze(['explicit', 'policy']),
    invokesInference: false,
    emits: NEURA_NODE_PORT_COMPATIBILITY[NEURA_MODEL_RANK_NODE_KIND].emits,
    accepts: NEURA_NODE_PORT_COMPATIBILITY[NEURA_MODEL_RANK_NODE_KIND].accepts,
  }),
  Object.freeze({
    kind: NEURA_LLM_INFERENCE_NODE_KIND,
    category: NEURA_NODE_CATEGORY,
    label: 'Neura LLM Inference',
    description: 'Execute bounded LLM inference using an explicit provider/model, an upstream Neura model selection, or weighted policy rotation with failover.',
    operations: NEURA_LLM_INFERENCE_OPERATIONS,
    selectionModes: NEURA_MODEL_SELECTION_MODES,
    invokesInference: true,
    emits: NEURA_NODE_PORT_COMPATIBILITY[NEURA_LLM_INFERENCE_NODE_KIND].emits,
    accepts: NEURA_NODE_PORT_COMPATIBILITY[NEURA_LLM_INFERENCE_NODE_KIND].accepts,
  }),
  Object.freeze({
    kind: NEURA_INTELLIGENCE_NODE_KIND,
    category: NEURA_NODE_CATEGORY,
    label: 'Neura Composed Intelligence',
    description: 'Couple bounded Brain context hydration with explicit or policy-ranked model selection and prompt-isolated LLM inference.',
    operations: NEURA_INTELLIGENCE_OPERATIONS,
    selectionModes: NEURA_MODEL_SELECTION_MODES,
    invokesInference: true,
    emits: NEURA_NODE_PORT_COMPATIBILITY[NEURA_INTELLIGENCE_NODE_KIND].emits,
    accepts: NEURA_NODE_PORT_COMPATIBILITY[NEURA_INTELLIGENCE_NODE_KIND].accepts,
  }),
]);

const ALIAS_RE = /^[A-Z][A-Z0-9_]{0,47}$/;
const MODEL_ID_RE = /^[@A-Za-z0-9._:/-]{1,128}$/;

export function isNeuraNodeKind(kind) {
  return typeof kind === 'string' && NEURA_WORKFLOW_NODE_KINDS.includes(kind);
}

export function getNeuraOperationPermission(kind, operation) {
  const key = `${String(kind || '').trim()}:${String(operation || '').trim().toLowerCase()}`;
  return NEURA_NODE_PERMISSIONS[key] || null;
}

function validateIntelligenceSpecShape(spec, nodeId, errors) {
  if (spec === undefined || spec === null) return;
  if (typeof spec !== 'object' || Array.isArray(spec)) {
    errors.push(`Neura node "${nodeId}" intelligenceSpec must be an object.`);
    return;
  }
  if (spec.minimum !== undefined) {
    if (!Number.isFinite(spec.minimum) || spec.minimum < 0 || spec.minimum > 100) {
      errors.push(`Neura node "${nodeId}" intelligenceSpec.minimum must be between 0 and 100.`);
    }
  }
  if (spec.tolerance !== undefined) {
    if (!Number.isFinite(spec.tolerance) || spec.tolerance < 0 || spec.tolerance > 50) {
      errors.push(`Neura node "${nodeId}" intelligenceSpec.tolerance must be between 0 and 50.`);
    }
  }
  if (spec.dimensions !== undefined) {
    if (!spec.dimensions || typeof spec.dimensions !== 'object' || Array.isArray(spec.dimensions)) {
      errors.push(`Neura node "${nodeId}" intelligenceSpec.dimensions must be an object.`);
    } else {
      for (const dim of NEURA_SCORE_DIMENSIONS) {
        const val = spec.dimensions[dim];
        if (val !== undefined && (!Number.isFinite(val) || val < 0 || val > 100)) {
          errors.push(`Neura node "${nodeId}" intelligenceSpec.dimensions.${dim} must be between 0 and 100.`);
        }
      }
    }
  }
  if (spec.weights !== undefined) {
    if (!spec.weights || typeof spec.weights !== 'object' || Array.isArray(spec.weights)) {
      errors.push(`Neura node "${nodeId}" intelligenceSpec.weights must be an object.`);
    } else {
      let totalWeight = 0;
      for (const dim of NEURA_SCORE_DIMENSIONS) {
        const val = spec.weights[dim] ?? 1;
        if (!Number.isFinite(val) || val < 0) {
          errors.push(`Neura node "${nodeId}" intelligenceSpec.weights.${dim} must be >= 0.`);
        } else {
          totalWeight += val;
        }
      }
      if (totalWeight <= 0) {
        errors.push(`Neura node "${nodeId}" intelligenceSpec.weights must have at least one positive weight.`);
      }
    }
  }
}

export function validateNeuraBrainContextNode(node) {
  const errors = [];
  if (!node || typeof node !== 'object' || Array.isArray(node)) {
    return { valid: false, errors: ['Neura Brain Context node must be an object.'], code: NEURA_ERROR_CODES.NODE_INVALID };
  }
  const id = typeof node.id === 'string' && node.id.trim() ? node.id.trim() : '(unnamed)';
  if (containsEmbeddedCredentials(node)) {
    return {
      valid: false,
      errors: [`Neura Brain Context node "${id}" must not contain embedded credentials or raw secrets.`],
      code: NEURA_ERROR_CODES.SECRET_DETECTED,
    };
  }
  const op = typeof node.operation === 'string' && node.operation.trim()
    ? node.operation.trim().toLowerCase()
    : 'get_context';
  if (!NEURA_BRAIN_CONTEXT_OPERATIONS.includes(op)) {
    errors.push(`Neura Brain Context node "${id}" has invalid operation "${node.operation}". Expected one of: ${NEURA_BRAIN_CONTEXT_OPERATIONS.join(', ')}.`);
  }
  const selectionMode = typeof node.selectionMode === 'string' && node.selectionMode.trim()
    ? node.selectionMode.trim().toLowerCase()
    : 'explicit';
  if (!NEURA_BRAIN_SELECTION_MODES.includes(selectionMode)) {
    errors.push(`Neura Brain Context node "${id}" has invalid selectionMode "${node.selectionMode}". Expected one of: ${NEURA_BRAIN_SELECTION_MODES.join(', ')}.`);
  }
  const brainId = String(node.workingBrainId || node.working_brain_id || node.brainId || '').trim();
  if (brainId === 'working' || brainId === 'working_brain' || brainId === 'working-brain') {
    errors.push(`Neura Brain Context node "${id}" cannot use generic "${brainId}" alias; supply an explicit workingBrainId or use selectionMode "policy".`);
  }
  if (node.maxContextChars !== undefined) {
    const n = Number(node.maxContextChars);
    if (!Number.isInteger(n) || n < NEURA_LIMITS.MIN_CONTEXT_CHARS || n > NEURA_LIMITS.MAX_CONTEXT_CHARS) {
      errors.push(`Neura Brain Context node "${id}" maxContextChars must be an integer between ${NEURA_LIMITS.MIN_CONTEXT_CHARS} and ${NEURA_LIMITS.MAX_CONTEXT_CHARS}.`);
    }
  }
  if (node.maxNeighbors !== undefined) {
    const n = Number(node.maxNeighbors);
    if (!Number.isInteger(n) || n < 1 || n > NEURA_LIMITS.MAX_VIEWPORT_NEIGHBORS) {
      errors.push(`Neura Brain Context node "${id}" maxNeighbors must be an integer between 1 and ${NEURA_LIMITS.MAX_VIEWPORT_NEIGHBORS}.`);
    }
  }
  if (node.limit !== undefined) {
    const n = Number(node.limit);
    if (!Number.isInteger(n) || n < 1 || n > NEURA_LIMITS.MAX_MEMORY_LIMIT) {
      errors.push(`Neura Brain Context node "${id}" limit must be an integer between 1 and ${NEURA_LIMITS.MAX_MEMORY_LIMIT}.`);
    }
  }
  if (op === 'get_context' && node.actionId && node.query) {
    errors.push(`Neura Brain Context node "${id}" operation "get_context" accepts either actionId or query, not both.`);
  }
  return {
    valid: errors.length === 0,
    errors,
    code: errors.length === 0 ? null : NEURA_ERROR_CODES.NODE_INVALID,
  };
}

export function validateNeuraModelRankNode(node) {
  const errors = [];
  if (!node || typeof node !== 'object' || Array.isArray(node)) {
    return { valid: false, errors: ['Neura Model Rank node must be an object.'], code: NEURA_ERROR_CODES.NODE_INVALID };
  }
  const id = typeof node.id === 'string' && node.id.trim() ? node.id.trim() : '(unnamed)';
  if (containsEmbeddedCredentials(node)) {
    return {
      valid: false,
      errors: [`Neura Model Rank node "${id}" must not contain embedded credentials or raw secrets.`],
      code: NEURA_ERROR_CODES.SECRET_DETECTED,
    };
  }
  // Enforce strict architectural separation: model ranking/selection MUST NOT carry inference execution fields
  const forbiddenInferenceFields = ['prompt', 'system', 'temperature', 'maxTokens', 'executeInference'];
  for (const field of forbiddenInferenceFields) {
    if (node[field] !== undefined && node[field] !== null && node[field] !== '') {
      return {
        valid: false,
        errors: [`Neura Model Rank node "${id}" cannot specify inference field "${field}". Model ranking and selection must remain distinct from LLM inference.`],
        code: NEURA_ERROR_CODES.RANK_INFERENCE_BOUNDARY_VIOLATION,
      };
    }
  }
  const op = typeof node.operation === 'string' && node.operation.trim()
    ? node.operation.trim().toLowerCase()
    : 'rank_models';
  if (!NEURA_MODEL_RANK_OPERATIONS.includes(op)) {
    errors.push(`Neura Model Rank node "${id}" has invalid operation "${node.operation}". Expected one of: ${NEURA_MODEL_RANK_OPERATIONS.join(', ')}.`);
  }
  const selectionMode = typeof node.selectionMode === 'string' && node.selectionMode.trim()
    ? node.selectionMode.trim().toLowerCase()
    : 'policy';
  if (!['explicit', 'policy'].includes(selectionMode)) {
    errors.push(`Neura Model Rank node "${id}" has invalid selectionMode "${node.selectionMode}". Expected "explicit" or "policy".`);
  }
  if (selectionMode === 'explicit' && (op === 'select_model' || op === 'rank_models')) {
    if (!String(node.providerId || '').trim() && !String(node.modelId || node.model || '').trim()) {
      errors.push(`Neura Model Rank node "${id}" with selectionMode "explicit" requires providerId or modelId.`);
    }
  }
  if (node.modelId !== undefined && node.modelId !== null && String(node.modelId).trim() && !MODEL_ID_RE.test(String(node.modelId).trim())) {
    errors.push(`Neura Model Rank node "${id}" has invalid modelId format.`);
  }
  if (node.alias !== undefined && node.alias !== null && String(node.alias).trim() && !ALIAS_RE.test(String(node.alias).trim().toUpperCase())) {
    errors.push(`Neura Model Rank node "${id}" has invalid account alias format.`);
  }
  if (node.topK !== undefined) {
    const n = Number(node.topK);
    if (!Number.isInteger(n) || n < 1 || n > NEURA_LIMITS.MAX_RANKED_CANDIDATES) {
      errors.push(`Neura Model Rank node "${id}" topK must be an integer between 1 and ${NEURA_LIMITS.MAX_RANKED_CANDIDATES}.`);
    }
  }
  validateIntelligenceSpecShape(node.intelligenceSpec || node.intelligenceRequirement, id, errors);
  return {
    valid: errors.length === 0,
    errors,
    code: errors.length === 0 ? null : NEURA_ERROR_CODES.NODE_INVALID,
  };
}

export function validateNeuraLlmInferenceNode(node) {
  const errors = [];
  if (!node || typeof node !== 'object' || Array.isArray(node)) {
    return { valid: false, errors: ['Neura LLM Inference node must be an object.'], code: NEURA_ERROR_CODES.NODE_INVALID };
  }
  const id = typeof node.id === 'string' && node.id.trim() ? node.id.trim() : '(unnamed)';
  if (containsEmbeddedCredentials(node)) {
    return {
      valid: false,
      errors: [`Neura LLM Inference node "${id}" must not contain embedded credentials or raw secrets.`],
      code: NEURA_ERROR_CODES.SECRET_DETECTED,
    };
  }
  const op = typeof node.operation === 'string' && node.operation.trim()
    ? node.operation.trim().toLowerCase()
    : 'infer';
  if (!NEURA_LLM_INFERENCE_OPERATIONS.includes(op)) {
    errors.push(`Neura LLM Inference node "${id}" has invalid operation "${node.operation}". Expected one of: ${NEURA_LLM_INFERENCE_OPERATIONS.join(', ')}.`);
  }
  const selectionMode = typeof node.selectionMode === 'string' && node.selectionMode.trim()
    ? node.selectionMode.trim().toLowerCase()
    : (node.providerId || node.model ? 'explicit' : 'policy');
  if (!NEURA_MODEL_SELECTION_MODES.includes(selectionMode)) {
    errors.push(`Neura LLM Inference node "${id}" has invalid selectionMode "${node.selectionMode}". Expected one of: ${NEURA_MODEL_SELECTION_MODES.join(', ')}.`);
  }
  if (node.prompt !== undefined && node.prompt !== null) {
    if (typeof node.prompt !== 'string' || node.prompt.length > NEURA_LIMITS.MAX_PROMPT_CHARS) {
      errors.push(`Neura LLM Inference node "${id}" prompt must be a string <= ${NEURA_LIMITS.MAX_PROMPT_CHARS} chars.`);
    }
  }
  if (node.system !== undefined && node.system !== null) {
    if (typeof node.system !== 'string' || node.system.length > NEURA_LIMITS.MAX_SYSTEM_CHARS) {
      errors.push(`Neura LLM Inference node "${id}" system prompt must be a string <= ${NEURA_LIMITS.MAX_SYSTEM_CHARS} chars.`);
    }
  }
  if (node.temperature !== undefined) {
    const t = Number(node.temperature);
    if (!Number.isFinite(t) || t < 0 || t > 2) {
      errors.push(`Neura LLM Inference node "${id}" temperature must be between 0 and 2.`);
    }
  }
  if (node.maxTokens !== undefined) {
    const n = Number(node.maxTokens);
    if (!Number.isInteger(n) || n < NEURA_LIMITS.MIN_MAX_TOKENS || n > NEURA_LIMITS.MAX_TOKENS) {
      errors.push(`Neura LLM Inference node "${id}" maxTokens must be an integer between ${NEURA_LIMITS.MIN_MAX_TOKENS} and ${NEURA_LIMITS.MAX_TOKENS}.`);
    }
  }
  if (node.maxOutputChars !== undefined) {
    const n = Number(node.maxOutputChars);
    if (!Number.isInteger(n) || n < 64 || n > NEURA_LIMITS.MAX_OUTPUT_CHARS) {
      errors.push(`Neura LLM Inference node "${id}" maxOutputChars must be an integer between 64 and ${NEURA_LIMITS.MAX_OUTPUT_CHARS}.`);
    }
  }
  if (node.model !== undefined && node.model !== null && String(node.model).trim() && !MODEL_ID_RE.test(String(node.model).trim())) {
    errors.push(`Neura LLM Inference node "${id}" has invalid model identifier format.`);
  }
  if (node.alias !== undefined && node.alias !== null && String(node.alias).trim() && !ALIAS_RE.test(String(node.alias).trim().toUpperCase())) {
    errors.push(`Neura LLM Inference node "${id}" has invalid account alias format.`);
  }
  return {
    valid: errors.length === 0,
    errors,
    code: errors.length === 0 ? null : NEURA_ERROR_CODES.NODE_INVALID,
  };
}

export function validateNeuraIntelligenceNode(node) {
  const errors = [];
  if (!node || typeof node !== 'object' || Array.isArray(node)) {
    return { valid: false, errors: ['Neura Composed Intelligence node must be an object.'], code: NEURA_ERROR_CODES.NODE_INVALID };
  }
  const id = typeof node.id === 'string' && node.id.trim() ? node.id.trim() : '(unnamed)';
  if (containsEmbeddedCredentials(node)) {
    return {
      valid: false,
      errors: [`Neura Composed Intelligence node "${id}" must not contain embedded credentials or raw secrets.`],
      code: NEURA_ERROR_CODES.SECRET_DETECTED,
    };
  }
  const op = typeof node.operation === 'string' && node.operation.trim()
    ? node.operation.trim().toLowerCase()
    : 'compose';
  if (!NEURA_INTELLIGENCE_OPERATIONS.includes(op)) {
    errors.push(`Neura Composed Intelligence node "${id}" has invalid operation "${node.operation}". Expected one of: ${NEURA_INTELLIGENCE_OPERATIONS.join(', ')}.`);
  }
  const brainId = String(node.workingBrainId || node.working_brain_id || node.brainId || '').trim();
  if (brainId === 'working' || brainId === 'working_brain' || brainId === 'working-brain') {
    errors.push(`Neura Composed Intelligence node "${id}" cannot use generic "${brainId}" alias; supply an explicit workingBrainId or brainSelectionMode "policy".`);
  }
  if (node.prompt !== undefined && node.prompt !== null) {
    if (typeof node.prompt !== 'string' || node.prompt.length > NEURA_LIMITS.MAX_COMPOSED_PROMPT_CHARS) {
      errors.push(`Neura Composed Intelligence node "${id}" prompt must be a string <= ${NEURA_LIMITS.MAX_COMPOSED_PROMPT_CHARS} chars.`);
    }
  }
  if (node.maxContextChars !== undefined) {
    const n = Number(node.maxContextChars);
    if (!Number.isInteger(n) || n < NEURA_LIMITS.MIN_CONTEXT_CHARS || n > NEURA_LIMITS.MAX_COMPOSED_CONTEXT_CHARS) {
      errors.push(`Neura Composed Intelligence node "${id}" maxContextChars must be an integer between ${NEURA_LIMITS.MIN_CONTEXT_CHARS} and ${NEURA_LIMITS.MAX_COMPOSED_CONTEXT_CHARS}.`);
    }
  }
  if (node.maxTokens !== undefined) {
    const n = Number(node.maxTokens);
    if (!Number.isInteger(n) || n < NEURA_LIMITS.MIN_COMPOSED_MAX_TOKENS || n > NEURA_LIMITS.MAX_COMPOSED_MAX_TOKENS) {
      errors.push(`Neura Composed Intelligence node "${id}" maxTokens must be an integer between ${NEURA_LIMITS.MIN_COMPOSED_MAX_TOKENS} and ${NEURA_LIMITS.MAX_COMPOSED_MAX_TOKENS}.`);
    }
  }
  validateIntelligenceSpecShape(node.intelligenceSpec || node.intelligenceRequirement, id, errors);
  return {
    valid: errors.length === 0,
    errors,
    code: errors.length === 0 ? null : NEURA_ERROR_CODES.NODE_INVALID,
  };
}

export function validateNeuraNode(node) {
  if (!node || typeof node !== 'object' || Array.isArray(node)) {
    return { valid: false, errors: ['Neura workflow node must be an object.'], code: NEURA_ERROR_CODES.NODE_INVALID };
  }
  switch (node.kind) {
    case NEURA_BRAIN_CONTEXT_NODE_KIND:
      return validateNeuraBrainContextNode(node);
    case NEURA_MODEL_RANK_NODE_KIND:
      return validateNeuraModelRankNode(node);
    case NEURA_LLM_INFERENCE_NODE_KIND:
      return validateNeuraLlmInferenceNode(node);
    case NEURA_INTELLIGENCE_NODE_KIND:
      return validateNeuraIntelligenceNode(node);
    default:
      return {
        valid: false,
        errors: [`Unsupported Neura node kind "${node.kind}". Expected one of: ${NEURA_WORKFLOW_NODE_KINDS.join(', ')}.`],
        code: NEURA_ERROR_CODES.NODE_INVALID,
      };
  }
}

export function validateNeuraPortCompatibility(sourceNode, targetNode) {
  const sourceKind = sourceNode?.kind || 'capability_endpoint';
  const targetKind = targetNode?.kind || 'capability_endpoint';

  if (isNeuraNodeKind(sourceKind) || isNeuraNodeKind(targetKind)) {
    // Prevent connecting a model ranker directly into Terra Burrow deployment without an inference/build step
    if (sourceKind === NEURA_MODEL_RANK_NODE_KIND && targetKind === 'terra_burrow') {
      return {
        compatible: false,
        warning: `Neura Model Rank node "${sourceNode?.id || '(unnamed)'}" emits a model selection receipt, not a deployable artifact for Terra Burrow "${targetNode?.id || '(unnamed)'}".`,
      };
    }
    return { compatible: true, warning: null };
  }
  return { compatible: true, warning: null };
}

export function boundNeuraText(text, maxChars = NEURA_LIMITS.MAX_OUTPUT_CHARS) {
  const redactionState = { redacted: false };
  const safeText = redactSecretFields(String(text ?? ''), redactionState);
  const limit = Math.max(64, Math.min(NEURA_LIMITS.MAX_OUTPUT_CHARS, Number(maxChars) || NEURA_LIMITS.MAX_OUTPUT_CHARS));
  const truncated = safeText.length > limit;
  return {
    text: truncated ? safeText.slice(0, limit) : safeText,
    truncated,
    redacted: redactionState.redacted,
    charCount: truncated ? limit : safeText.length,
    originalCharCount: safeText.length,
  };
}

export function createNeuraObservabilityEnvelope({
  nodeId = null,
  nodeKind,
  operation,
  durationMs = 0,
  selectionMode = null,
  selectionSource = null,
  invokesInference = false,
  redacted = false,
  truncated = false,
  tokenUsage = null,
  failoverChain = null,
  stageTimings = null,
  traceId = null,
} = {}) {
  return Object.freeze({
    category: NEURA_NODE_CATEGORY,
    nodeId,
    nodeKind,
    operation,
    durationMs: Math.max(0, Math.round(Number(durationMs) || 0)),
    selectionMode,
    selectionSource,
    invokesInference: Boolean(invokesInference),
    redacted: Boolean(redacted),
    truncated: Boolean(truncated),
    ...(tokenUsage ? { tokenUsage } : {}),
    ...(Array.isArray(failoverChain) ? { failoverChain } : {}),
    ...(stageTimings ? { stageTimings } : {}),
    ...(traceId ? { traceId } : {}),
  });
}
