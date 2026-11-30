/**
 * Repository Source Asset Storage, Materialization, Callable Operations,
 * and Capability Workflow Composition.
 *
 * ATAX orchestrates materialization and routing; it does not execute arbitrary
 * languages itself.
 */
import { routeCodeExecution } from './code-execution-router.mjs';

async function sha256Hex(text) {
  const bytes = new TextEncoder().encode(text);
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
}

/**
 * Store repository source as a canonical backend asset with SHA-256 integrity,
 * retaining originUrl purely as sync metadata so execution never depends on external reachability.
 */
export async function storeRepositoryAsset(repository, files = []) {
  if (!repository || !repository.id) {
    throw new Error('Repository record with id is required');
  }
  const normalizedFiles = (Array.isArray(files) ? files : []).map((f) => {
    const path = String(f.path || '').replace(/^\/+/, '');
    if (!path || path.includes('..')) {
      throw new Error(`Invalid repository file path: ${f.path}`);
    }
    const content = String(f.content ?? '');
    return { path, content, sizeBytes: new TextEncoder().encode(content).length };
  });

  normalizedFiles.sort((a, b) => a.path.localeCompare(b.path));
  const archivePayload = JSON.stringify({
    repositoryId: repository.id,
    originUrl: repository.originUrl || '',
    revision: repository.revision || 'HEAD',
    files: normalizedFiles.map((f) => ({ path: f.path, content: f.content })),
  });

  const contentSha256 = await sha256Hex(archivePayload);
  const sizeBytes = new TextEncoder().encode(archivePayload).length;
  const assetRef = repository.sourceAssetRef || `asset://repo/${repository.id}/${contentSha256.slice(0, 12)}`;

  return {
    repositoryId: repository.id,
    assetRef,
    revision: repository.revision || 'HEAD',
    storageBackend: 'supabase_inline',
    contentSha256,
    sizeBytes,
    filesManifest: normalizedFiles.map((f) => ({ path: f.path, sizeBytes: f.sizeBytes })),
    archivePayload,
    storedAt: new Date().toISOString(),
  };
}

/**
 * Materialize a stored repository asset into a verified execution bundle for a TargetEnvironment.
 * Fails closed if the stored asset is missing or fails SHA-256 integrity verification.
 */
export async function materializeRepositoryAsset(repository, storedAsset, targetEnvironmentId) {
  if (!repository || !repository.id) {
    throw new Error('Repository metadata is required');
  }
  if (!storedAsset || typeof storedAsset.archivePayload !== 'string' || !storedAsset.contentSha256) {
    throw new Error('Stored repository source asset is missing; cannot materialize without backend asset');
  }
  const actualSha = await sha256Hex(storedAsset.archivePayload);
  if (actualSha !== storedAsset.contentSha256) {
    throw new Error('Stored repository asset failed SHA-256 integrity verification');
  }
  const parsed = JSON.parse(storedAsset.archivePayload);
  return {
    repositoryId: repository.id,
    originUrl: repository.originUrl,
    revision: storedAsset.revision || repository.revision || null,
    sourceAssetRef: storedAsset.assetRef,
    contentSha256: actualSha,
    targetEnvironmentId,
    verifiedIntegrity: true,
    files: Array.isArray(parsed.files) ? parsed.files : [],
    materializedAt: new Date().toISOString(),
  };
}

/**
 * Resolve a callable Repository operation, validate inputs, and route execution
 * through Capability -> Code -> Target Environment -> Service -> Account -> gravity.
 */
export async function planRepositoryOperationExecution({
  capability = null,
  repository,
  storedAsset,
  operationSlug,
  input = {},
  environments = null,
  services = null,
  accounts = [],
  request = {},
  nowMs = Date.now(),
}) {
  if (!repository || !Array.isArray(repository.operations)) {
    throw new Error('Repository with operations is required');
  }
  const op = repository.operations.find((o) => o.slug === operationSlug || o.id === operationSlug);
  if (!op) {
    throw new Error(`Repository operation not found: ${operationSlug}`);
  }

  const requiredFields = Array.isArray(op.inputSchema?.required) ? op.inputSchema.required : [];
  for (const field of requiredFields) {
    if (input?.[field] === undefined) {
      throw new Error(`Missing required operation input: ${field}`);
    }
  }

  const decision = routeCodeExecution({
    capability,
    code: repository,
    operationSlug: op.slug || op.id,
    environments,
    services,
    accounts,
    request,
    nowMs,
  });

  let materialized = null;
  if (decision.selected && storedAsset) {
    materialized = await materializeRepositoryAsset(
      repository,
      storedAsset,
      decision.selected.environmentId
    );
  }

  return {
    operation: op,
    input,
    decision,
    materialized,
  };
}

/**
 * Compose and plan a Capability Workflow:
 * Workflows compose Capabilities; outputs from upstream Capabilities feed downstream Capability inputs.
 * Provider/Service/Environment routing remains strictly below the workflow composition layer.
 */
export function composeCapabilityWorkflow({
  workflow,
  capabilitiesById = new Map(),
  accounts = [],
  initialInputs = {},
  request = {},
  nowMs = Date.now(),
}) {
  if (!workflow || !Array.isArray(workflow.steps)) {
    throw new Error('Workflow definition with steps array is required');
  }

  const stepResults = [];
  const outputsByStep = new Map();

  for (const step of workflow.steps) {
    const cap = capabilitiesById.get(step.capabilityId) || capabilitiesById.get(step.capabilitySlug);
    if (!cap) {
      throw new Error(`Workflow step "${step.id}" references unknown capability: ${step.capabilityId || step.capabilitySlug}`);
    }

    // Resolve step inputs from initialInputs and upstream capability outputs
    const resolvedInputs = { ...(initialInputs || {}), ...(step.inputs || {}) };
    for (const binding of Array.isArray(step.inputBindings) ? step.inputBindings : []) {
      const upstream = outputsByStep.get(binding.fromStepId);
      if (upstream && binding.sourceOutput in upstream) {
        resolvedInputs[binding.targetInput] = upstream[binding.sourceOutput];
      }
    }

    let routingDecision = null;
    if (step.kind === 'script' || step.kind === 'repository') {
      const code = (cap.code || []).find((c) => c.id === step.codeId || c.name === step.codeId) || cap.code?.[0];
      if (!code) {
        throw new Error(`Workflow step "${step.id}" could not resolve code in capability ${cap.id}`);
      }
      routingDecision = routeCodeExecution({
        capability: cap,
        code,
        operationSlug: step.operationSlug || null,
        accounts,
        request,
        nowMs,
      });
    }

    const simulatedOutput = step.outputPreview || {
      capabilityId: cap.id,
      stepId: step.id,
      status: routingDecision ? (routingDecision.selected ? 'routed' : 'no_eligible_route') : 'planned',
      selectedEnvironmentId: routingDecision?.selected?.environmentId || null,
    };
    outputsByStep.set(step.id, simulatedOutput);

    stepResults.push({
      stepId: step.id,
      capabilityId: cap.id,
      kind: step.kind || 'capability',
      resolvedInputs,
      routingDecision,
      outputs: simulatedOutput,
    });
  }

  return {
    workflowId: workflow.id || workflow.slug,
    status: 'planned',
    steps: stepResults,
    evaluatedAt: new Date(nowMs).toISOString(),
  };
}
