/**
 * shared/distributed-workflow-contract.mjs
 *
 * Transport-neutral, versioned contract for ATAX Distributed Capability Workflow Delegation.
 *
 * Compatible with Cloudflare Workers, Node.js (>= 18), and browser bundles.
 * Reuses the canonical Capability Workflow security/redaction primitives and
 * Recursive FMRL v2.1 bounds without introducing a competing workflow engine
 * or global scheduler.
 */
import {
  containsEmbeddedCredentials,
  redactSecretFields,
  summarizeBoundedValue,
} from './capability-workflow-contract.mjs';

export const DISTRIBUTED_WORKFLOW_PROTOCOL = 'atax-workflow-execution-v1';
export const FMRL_RECURSIVE_PROTOCOL = 'fmrl-recursive-v2.1';

export const TARGET_CLASSES = Object.freeze([
  'remote_device',
  'cloud_remote',
  'non_repo_ci',
  'cloud_sandbox',
  'persistent_hosting',
]);

export const OUTBOX_EVENT_TYPES = Object.freeze([
  'workflow.admitted',
  'dispatch.ready',
  'dispatch.completed',
  'dispatch.failed',
  'dispatch.expired',
  'workflow.completed',
  'workflow.failed',
  'workflow.cancelled',
]);

export const PLACEMENT_MODES = Object.freeze([
  'local_only',
  'remote_preferred',
  'remote_required',
  'automatic',
]);

export const EXECUTION_KINDS = Object.freeze([
  'workflow_node',
  'sub_workflow',
  'workflow_chunk',
]);

export const PAYLOAD_MODES = Object.freeze([
  'inline',
  'artifact_ref',
  'inline_or_artifact_refs',
]);

export const DISPATCH_STATUSES = Object.freeze([
  'pending',
  'accepted',
  'running',
  'succeeded',
  'failed',
  'timed_out',
  'cancelled',
  'rejected',
  'expired',
]);

export const TERMINAL_DISPATCH_STATUSES = Object.freeze([
  'succeeded',
  'failed',
  'timed_out',
  'cancelled',
  'rejected',
  'expired',
]);

export const RECEIPT_STATUSES = Object.freeze([
  'accepted',
  'running',
  'succeeded',
  'failed',
  'timed_out',
  'cancelled',
  'rejected',
  'expired',
]);

export const AVAILABILITY_STATES = Object.freeze([
  'available',
  'foreground_active',
  'foreground_service',
  'bg_task_bounded',
  'suspended',
  'busy',
  'draining',
  'disabled',
  'stale',
  'offline',
]);

export const MAX_ENVELOPE_INPUT_BYTES = 32 * 1024;
export const MAX_RECEIPT_OUTPUT_BYTES = 128 * 1024;
export const MAX_RECEIPT_BYTES = 48 * 1024;
export const MAX_EVIDENCE_ITEMS = 32;
export const MAX_CHILD_RECEIPTS = 32;
export const DEFAULT_LEASE_SECONDS = 60;
export const MIN_LEASE_SECONDS = 10;
export const MAX_LEASE_SECONDS = 900;
export const DEFAULT_MAX_ATTEMPTS = 2;
export const MAX_ALLOWED_ATTEMPTS = 5;
export const DEFAULT_DEVICE_STALE_SECONDS = 120;
export const DEFAULT_DEPLOYMENT_STALE_SECONDS = 18_000;

const FMRL_TIER_ORDER = Object.freeze([
  'plane_0_preflight',
  'tier_1_ci',
  'tier_2_sandbox',
  'tier_3_codespaces',
  'tier_4_local_worker',
]);

const BRAIN_DUMP_KEYS = new Set([
  'fullBrain',
  'full_brain',
  'brainDump',
  'brain_dump',
  'entireBrain',
  'entire_brain',
  'visualState',
  'visual_state',
  'allStickyNotes',
  'all_sticky_notes',
]);

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

export function utf8ByteLength(value) {
  let serialized;
  try {
    serialized = typeof value === 'string' ? value : JSON.stringify(value ?? null);
  } catch {
    serialized = String(value ?? '');
  }
  return new TextEncoder().encode(serialized ?? 'null').length;
}

export function createDispatchId(prefix = 'dispatch_') {
  const bytes = new Uint8Array(9);
  const cryptoApi = globalThis.crypto;
  if (cryptoApi && typeof cryptoApi.getRandomValues === 'function') {
    cryptoApi.getRandomValues(bytes);
  } else {
    for (let i = 0; i < bytes.length; i += 1) {
      bytes[i] = Math.floor(Math.random() * 256);
    }
  }
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  return `${prefix}${hex}`;
}

export function buildIdempotencyKey(runId, nodeId, attempt = 1) {
  const safeRun = String(runId || '').trim();
  const safeNode = String(nodeId || '').trim();
  const safeAttempt = Math.max(1, Math.floor(Number(attempt) || 1));
  return `${safeRun}:${safeNode}:${safeAttempt}`;
}

export function buildLogicalIdempotencyKey(runId, nodeId) {
  return `${String(runId || '').trim()}:${String(nodeId || '').trim()}`;
}

export function containsBrainDumpPayload(value, seen = new WeakSet()) {
  if (!value || typeof value !== 'object') return false;
  if (seen.has(value)) return false;
  seen.add(value);
  if (Array.isArray(value)) {
    return value.some((item) => containsBrainDumpPayload(item, seen));
  }
  for (const [k, v] of Object.entries(value)) {
    if (BRAIN_DUMP_KEYS.has(k) && v !== null && v !== undefined) {
      return true;
    }
    if (containsBrainDumpPayload(v, seen)) return true;
  }
  return false;
}

/**
 * Normalizes a registered execution target from any registry:
 *  - `atax_local_workers` (remote_device: linux, darwin/macos, android, ios)
 *  - `atax_workers` deployments (control-plane metadata only; never workload targets)
 *  - future `cloud_remote` targets (external compute; Cloudflare Worker replicas are excluded)
 *
 * Preserves underlying ownership and lifecycle semantics without conflating registries.
 */
export function normalizeExecutionTarget(raw, { nowMs = Date.now() } = {}) {
  if (!isObj(raw)) return null;

  const meta = isObj(raw.metadata) ? raw.metadata : {};
  const explicitClass = raw.targetClass || raw.target_class || meta.targetClass || meta.target_class || null;
  const hasAppUrl = typeof (raw.appUrl || raw.app_url) === 'string' && String(raw.appUrl || raw.app_url).trim().startsWith('https://');
  const provider = String(raw.provider || raw.providerId || meta.provider || meta.providerId || '').trim().toLowerCase();
  if (
    explicitClass === 'atax_deployment' ||
    explicitClass === 'cloudflare_worker' ||
    raw.resourceKind === 'atax_deployment' ||
    raw.resourceKind === 'cloudflare_worker' ||
    provider === 'atax_deployment' ||
    (provider === 'cloudflare_workers' && explicitClass !== 'cloud_remote') ||
    (!explicitClass && hasAppUrl)
  ) return null;
  const targetClass = TARGET_CLASSES.includes(explicitClass) ? explicitClass : 'remote_device';

  const workerId = String(raw.workerId || raw.worker_id || raw.deploymentId || raw.deployment_id || '').trim();
  if (!workerId) return null;

  const rawPlatform = String(
    raw.platform || meta.platform || ''
  ).trim().toLowerCase();
  const platform = rawPlatform === 'macos' ? 'darwin' : rawPlatform;
  const arch = String(raw.arch || meta.arch || '').trim().toLowerCase();
  const runtime = String(
    raw.runtime || meta.runtime || (platform === 'android' ? 'android-kotlin' : platform === 'ios' ? 'ios-swift' : 'node')
  ).trim();
  const runtimeVersion = String(raw.runtimeVersion || raw.runtime_version || meta.nodeVersion || meta.runtimeVersion || '').trim();

  const protocolVersions = Array.isArray(raw.protocolVersions || raw.protocol_versions || meta.protocolVersions || meta.protocol_versions)
    ? Array.from(new Set((raw.protocolVersions || raw.protocol_versions || meta.protocolVersions || meta.protocol_versions).map((v) => String(v).trim()).filter(Boolean)))
    : [DISTRIBUTED_WORKFLOW_PROTOCOL];

  const capabilities = Array.from(
    new Set(
      [
        ...(Array.isArray(raw.capabilities) ? raw.capabilities : []),
        ...(Array.isArray(meta.capabilities) ? meta.capabilities : []),
        ...(Array.isArray(meta.workflowCapabilities) ? meta.workflowCapabilities : []),
      ]
        .map((c) => String(c || '').trim())
        .filter(Boolean)
    )
  ).sort();

  const lastHeartbeatAt = raw.lastHeartbeatAt || raw.last_heartbeat_at || raw.updated_at || null;
  const lastHbMs = lastHeartbeatAt ? Date.parse(String(lastHeartbeatAt)) : NaN;
  const heartbeatAgeSeconds = Number.isFinite(lastHbMs)
    ? Math.max(0, Math.round((nowMs - lastHbMs) / 1000))
    : null;

  const isMobile = platform === 'android' || platform === 'ios';
  const backgroundRestricted = Boolean(
    raw.backgroundRestricted ?? raw.background_restricted ?? meta.backgroundRestricted ?? meta.background_restricted ?? isMobile
  );

  const rawStatus = String(raw.status || 'offline').trim().toLowerCase();
  const rawAvailability = String(
    raw.availabilityState || raw.availability_state || meta.availabilityState || meta.availability_state || ''
  ).trim().toLowerCase();

  let availabilityState;
  if (AVAILABILITY_STATES.includes(rawAvailability)) {
    availabilityState = rawAvailability;
  } else if (rawStatus === 'offline' || rawStatus === 'disabled' || rawStatus === 'draining' || rawStatus === 'stale') {
    availabilityState = rawStatus;
  } else if (rawStatus === 'busy') {
    availabilityState = 'busy';
  } else if (isMobile) {
    availabilityState = meta.foreground === true ? 'foreground_active' : 'suspended';
  } else {
    availabilityState = 'available';
  }

  const maxConcurrency = Math.max(
    1,
    Math.min(
      1000,
      Math.floor(
        Number(raw.maxConcurrency ?? raw.max_concurrency ?? meta.maxConcurrency ?? meta.max_concurrency ?? (isMobile ? 1 : 2)) || 1
      )
    )
  );

  const activeInvocations = Math.max(
    0,
    Math.floor(
      Number(
        raw.activeInvocations ??
          raw.active_invocations ??
          meta.activeInvocations ??
          meta.active_invocations ??
          (raw.current_job_id || rawStatus === 'busy' ? 1 : 0)
      ) || 0
    )
  );

  const dispatchWeight = Math.max(
    0.001,
    Math.min(1000, Number(raw.dispatchWeight ?? raw.dispatch_weight ?? meta.dispatchWeight ?? meta.dispatch_weight ?? 1) || 1)
  );

  const usageWindowInvocations = Math.max(0, Number(raw.usageWindowInvocations ?? raw.usage_window_invocations ?? 0) || 0);
  const usageWindowUnits = Math.max(0, Number(raw.usageWindowUnits ?? raw.usage_window_units ?? 0) || 0);

  const staleAfterSeconds = Math.max(
    15,
    Number(
      raw.staleAfterSeconds ??
        raw.stale_after_seconds ??
        (targetClass === 'atax_deployment' || (targetClass === 'cloud_remote' && hasAppUrl) ? DEFAULT_DEPLOYMENT_STALE_SECONDS : DEFAULT_DEVICE_STALE_SECONDS)
    ) || DEFAULT_DEVICE_STALE_SECONDS
  );

  const heartbeatFresh = heartbeatAgeSeconds !== null && heartbeatAgeSeconds <= staleAfterSeconds;
  const mobileExecutable = !backgroundRestricted || ['available', 'foreground_active', 'foreground_service', 'bg_task_bounded'].includes(availabilityState);
  const statusOnline = !['offline', 'disabled', 'draining', 'stale', 'suspended'].includes(rawStatus) &&
    !['offline', 'disabled', 'draining', 'stale', 'suspended'].includes(availabilityState);
  const explicitConnectionState = String(raw.connectionState || raw.connection_state || meta.connectionState || '').trim().toLowerCase();
  const connectionState = rawStatus === 'offline' || explicitConnectionState === 'offline'
    ? 'offline'
    : heartbeatFresh
      ? 'connected'
      : 'stale';
  const explicitExecutionState = String(raw.executionState || raw.execution_state || meta.executionState || '').trim().toLowerCase();
  const executionState = ['available', 'busy', 'suspended', 'draining', 'disabled'].includes(explicitExecutionState)
    ? explicitExecutionState
    : ['busy', 'suspended', 'draining', 'disabled'].includes(availabilityState)
      ? availabilityState
      : activeInvocations >= maxConcurrency || rawStatus === 'busy'
        ? 'busy'
        : 'available';
  const online = Boolean(
    (raw.online !== undefined ? raw.online : true) &&
      heartbeatFresh &&
      statusOnline &&
      mobileExecutable
  );

  const maxExecutionSeconds = raw.maxExecutionSeconds ??
    meta.maxExecutionSeconds ??
    (platform === 'ios' && availabilityState === 'bg_task_bounded' ? 25 : null);

  return {
    workerId,
    targetClass,
    endpointIdentity: String(raw.appUrl || raw.app_url || raw.endpointIdentity || `remote://${workerId}`).trim(),
    ...(hasAppUrl ? { appUrl: String(raw.appUrl || raw.app_url).trim() } : {}),
    hostname: String(raw.hostname || meta.hostname || '').trim() || null,
    platform: platform || null,
    arch: arch || null,
    runtime,
    runtimeVersion: runtimeVersion || null,
    protocolVersions,
    capabilities,
    status: rawStatus,
    connectionState,
    executionState,
    canReceiveMessages: connectionState === 'connected',
    workerSessionId: raw.workerSessionId || raw.worker_session_id || meta.workerSessionId || null,
    currentExecutionId: raw.currentExecutionId || raw.current_execution_id || meta.currentExecutionId || null,
    currentPhase: raw.currentPhase || raw.current_phase || meta.currentPhase || null,
    lastProgressAt: raw.lastProgressAt || raw.last_progress_at || meta.lastProgressAt || null,
    availabilityState,
    backgroundRestricted,
    maxExecutionSeconds: maxExecutionSeconds !== null ? Number(maxExecutionSeconds) : null,
    online,
    heartbeatFresh,
    lastHeartbeatAt,
    heartbeatAgeSeconds,
    activeInvocations,
    maxConcurrency,
    dispatchWeight,
    usageWindowInvocations,
    usageWindowUnits,
    region: String(raw.region || meta.region || '').trim() || null,
    transportModes: Array.isArray(raw.transportModes || meta.transportModes)
      ? (raw.transportModes || meta.transportModes).map(String)
      : ['inline', 'artifact_ref'],
    ownerSubject: String(raw.ownerSubject || raw.owner_subject || meta.ownerSubject || '').trim() || null,
    authScope: String(raw.authScope || meta.authScope || 'atax:write').trim(),
    draining: rawStatus === 'draining' || availabilityState === 'draining',
    disabled: rawStatus === 'disabled' || availabilityState === 'disabled',
  };
}

/**
 * Validates that a child FMRL envelope obeys parent-bound monotonicity rules:
 *  - exact protocol fmrl-recursive-v2.1
 *  - depth === parent.depth + 1 and depth <= parent.maxDepth
 *  - rootRunId preserved, parentRunId === parent.runId
 *  - budgetRemaining <= parent.budgetRemaining
 *  - scarcityTierCap does not escalate above parent.scarcityTierCap
 *  - cycleGuard contains all parent cycleGuard entries and no duplicates
 */
export function validateFmrlInheritance(childFmrl, parentFmrl = null) {
  const errors = [];
  if (!isObj(childFmrl)) {
    return { valid: false, errors: ['FMRL envelope must be an object.'] };
  }
  if (childFmrl.protocol !== FMRL_RECURSIVE_PROTOCOL) {
    errors.push(`Unsupported FMRL protocol "${childFmrl.protocol}"; expected "${FMRL_RECURSIVE_PROTOCOL}".`);
  }
  if (!Number.isInteger(childFmrl.depth) || childFmrl.depth < 0) {
    errors.push('FMRL depth must be a non-negative integer.');
  }
  if (!Number.isInteger(childFmrl.maxDepth) || childFmrl.maxDepth < 0 || childFmrl.maxDepth > 4) {
    errors.push('FMRL maxDepth must be an integer between 0 and 4.');
  }
  if (Number.isInteger(childFmrl.depth) && Number.isInteger(childFmrl.maxDepth) && childFmrl.depth > childFmrl.maxDepth) {
    errors.push(`FMRL depth (${childFmrl.depth}) exceeds maxDepth (${childFmrl.maxDepth}).`);
  }
  if (!FMRL_TIER_ORDER.includes(childFmrl.scarcityTierCap)) {
    errors.push(`Invalid FMRL scarcityTierCap "${childFmrl.scarcityTierCap}".`);
  }
  if (!Array.isArray(childFmrl.cycleGuard)) {
    errors.push('FMRL cycleGuard must be an array.');
  } else if (new Set(childFmrl.cycleGuard).size !== childFmrl.cycleGuard.length) {
    errors.push('FMRL cycleGuard contains duplicate entries.');
  }
  if (!Number.isFinite(childFmrl.budgetRemaining) || childFmrl.budgetRemaining < 0) {
    errors.push('FMRL budgetRemaining must be a non-negative number.');
  }

  if (parentFmrl && isObj(parentFmrl)) {
    if (childFmrl.rootRunId !== parentFmrl.rootRunId) {
      errors.push('FMRL child rootRunId must match parent rootRunId.');
    }
    if (childFmrl.parentRunId !== parentFmrl.runId) {
      errors.push('FMRL child parentRunId must match parent runId.');
    }
    if (childFmrl.depth !== parentFmrl.depth + 1) {
      errors.push(`FMRL child depth (${childFmrl.depth}) must equal parent.depth + 1 (${parentFmrl.depth + 1}).`);
    }
    if (childFmrl.maxDepth > parentFmrl.maxDepth) {
      errors.push(`FMRL child maxDepth (${childFmrl.maxDepth}) cannot exceed parent maxDepth (${parentFmrl.maxDepth}).`);
    }
    if (childFmrl.budgetRemaining > parentFmrl.budgetRemaining) {
      errors.push(`FMRL child budgetRemaining (${childFmrl.budgetRemaining}) cannot exceed parent budgetRemaining (${parentFmrl.budgetRemaining}).`);
    }
    const parentTierIdx = FMRL_TIER_ORDER.indexOf(parentFmrl.scarcityTierCap);
    const childTierIdx = FMRL_TIER_ORDER.indexOf(childFmrl.scarcityTierCap);
    if (parentTierIdx >= 0 && childTierIdx > parentTierIdx) {
      errors.push(`FMRL child scarcityTierCap (${childFmrl.scarcityTierCap}) cannot escalate above parent (${parentFmrl.scarcityTierCap}).`);
    }
    const parentGuard = Array.isArray(parentFmrl.cycleGuard) ? parentFmrl.cycleGuard : [];
    const childGuard = Array.isArray(childFmrl.cycleGuard) ? childFmrl.cycleGuard : [];
    for (const entry of parentGuard) {
      if (!childGuard.includes(entry)) {
        errors.push(`FMRL child cycleGuard dropped parent ancestor "${entry}".`);
      }
    }
  }

  return { valid: errors.length === 0, errors };
}

/**
 * Creates a versioned, bounded execution envelope (`atax-workflow-execution-v1`).
 */
export function createExecutionEnvelope({
  dispatchId = createDispatchId(),
  workflowId,
  workflowRevision = 1,
  runId,
  nodeId,
  parentDispatchId = null,
  executionKind = 'workflow_node',
  target,
  attempt = 1,
  fenceToken = 1,
  deadline = null,
  timeoutMs = 30_000,
  inputs = {},
  inputMode = 'inline',
  artifactRefs = [],
  nodeSpec = {},
  policy = {},
  fmrl = null,
  gravity = null,
  ownerSubject = null,
  nowMs = Date.now(),
}) {
  const safeAttempt = Math.max(1, Math.floor(Number(attempt) || 1));
  const safeMaxAttempts = Math.max(
    safeAttempt,
    Math.min(MAX_ALLOWED_ATTEMPTS, Math.floor(Number(policy.maxAttempts ?? DEFAULT_MAX_ATTEMPTS) || DEFAULT_MAX_ATTEMPTS))
  );
  const leaseSeconds = Math.max(
    MIN_LEASE_SECONDS,
    Math.min(MAX_LEASE_SECONDS, Math.floor(Number(policy.leaseSeconds ?? DEFAULT_LEASE_SECONDS) || DEFAULT_LEASE_SECONDS))
  );
  const deadlineIso = deadline || new Date(nowMs + Math.max(1_000, Number(timeoutMs) || 30_000)).toISOString();

  const envelope = {
    protocol: DISTRIBUTED_WORKFLOW_PROTOCOL,
    dispatchId: String(dispatchId),
    workflowId: String(workflowId || ''),
    workflowRevision: Math.max(1, Math.floor(Number(workflowRevision) || 1)),
    runId: String(runId || ''),
    nodeId: String(nodeId || ''),
    parentDispatchId: parentDispatchId ? String(parentDispatchId) : null,
    executionKind: EXECUTION_KINDS.includes(executionKind) ? executionKind : 'workflow_node',
    target: {
      class: TARGET_CLASSES.includes(target?.class) ? target.class : 'remote_device',
      workerId: String(target?.workerId || '').trim(),
    },
    idempotencyKey: buildIdempotencyKey(runId, nodeId, safeAttempt),
    logicalIdempotencyKey: buildLogicalIdempotencyKey(runId, nodeId),
    fenceToken: Math.max(1, Math.floor(Number(fenceToken) || 1)),
    deadline: deadlineIso,
    inputs: {
      mode: PAYLOAD_MODES.includes(inputMode) ? inputMode : 'inline',
      value: inputs ?? {},
      ...(Array.isArray(artifactRefs) && artifactRefs.length > 0 ? { artifactRefs } : {}),
    },
    nodeSpec: {
      kind: nodeSpec.kind || 'capability_endpoint',
      ...(nodeSpec.capabilityCategory ? { capabilityCategory: nodeSpec.capabilityCategory } : {}),
      ...(nodeSpec.capabilityId ? { capabilityId: nodeSpec.capabilityId } : {}),
      ...(nodeSpec.endpointId ? { endpointId: nodeSpec.endpointId } : {}),
      ...(nodeSpec.subWorkflowId ? { subWorkflowId: nodeSpec.subWorkflowId } : {}),
      ...(nodeSpec.operation ? { operation: String(nodeSpec.operation).slice(0, 160) } : {}),
      ...(nodeSpec.label ? { label: String(nodeSpec.label).slice(0, 160) } : {}),
      ...(nodeSpec.timeoutMs ? { timeoutMs: Number(nodeSpec.timeoutMs) } : {}),
    },
    policy: {
      confirmationSatisfied: Boolean(policy.confirmationSatisfied),
      maxAttempts: safeMaxAttempts,
      attempt: safeAttempt,
      leaseSeconds,
      ...(policy.originDeploymentId ? { originDeploymentId: String(policy.originDeploymentId).trim() } : {}),
      ...(policy.sessionId ? { sessionId: String(policy.sessionId).trim() } : {}),
      ...(policy.clientId ? { clientId: String(policy.clientId).trim() } : {}),
      ...(policy.workingBrainId ? { workingBrainId: String(policy.workingBrainId).trim() } : {}),
    },
    fmrl: fmrl || null,
    ...(isObj(gravity)
      ? {
          gravity: {
            profileId: gravity.profileId ? String(gravity.profileId) : null,
            provider: gravity.provider ? String(gravity.provider) : null,
            account: gravity.account ? String(gravity.account) : null,
            resourceId: gravity.resourceId ? String(gravity.resourceId) : null,
            targetClass: gravity.targetClass ? String(gravity.targetClass) : null,
            decisionId: gravity.decisionId ? String(gravity.decisionId) : null,
            ...(gravity.targetAppUrl ? { targetAppUrl: String(gravity.targetAppUrl).trim() } : {}),
            ...(gravity.originDeploymentId ? { originDeploymentId: String(gravity.originDeploymentId).trim() } : {}),
          },
        }
      : {}),
    ...(ownerSubject ? { ownerSubject: String(ownerSubject) } : {}),
  };

  return envelope;
}

/**
 * Strictly validates an execution envelope before dispatch or target acceptance.
 */
export function validateExecutionEnvelope(envelope, { parentFmrl = null, maxInputBytes = MAX_ENVELOPE_INPUT_BYTES, artifactAuthorizer = null, ownerSubject = null } = {}) {
  const errors = [];
  if (!isObj(envelope)) {
    return { valid: false, errors: ['Execution envelope must be an object.'] };
  }
  if (envelope.protocol !== DISTRIBUTED_WORKFLOW_PROTOCOL) {
    errors.push(`Unsupported execution protocol "${envelope.protocol}"; expected "${DISTRIBUTED_WORKFLOW_PROTOCOL}".`);
  }
  for (const field of ['dispatchId', 'workflowId', 'runId', 'nodeId', 'idempotencyKey', 'deadline']) {
    if (typeof envelope[field] !== 'string' || !envelope[field].trim()) {
      errors.push(`Envelope field "${field}" must be a non-empty string.`);
    }
  }
  if (!Number.isInteger(envelope.workflowRevision) || envelope.workflowRevision < 1) {
    errors.push('Envelope workflowRevision must be a positive integer.');
  }
  if (!EXECUTION_KINDS.includes(envelope.executionKind)) {
    errors.push(`Unsupported executionKind "${envelope.executionKind}".`);
  }
  if (!isObj(envelope.target) || !TARGET_CLASSES.includes(envelope.target.class) || !String(envelope.target.workerId || '').trim()) {
    errors.push('Envelope target must include valid class and non-empty workerId.');
  }
  if (!Number.isInteger(envelope.fenceToken) || envelope.fenceToken < 1) {
    errors.push('Envelope fenceToken must be a positive integer.');
  }
  if (!Number.isFinite(Date.parse(envelope.deadline || ''))) {
    errors.push('Envelope deadline must be a valid ISO-8601 timestamp.');
  }
  if (!isObj(envelope.inputs) || !PAYLOAD_MODES.includes(envelope.inputs.mode)) {
    errors.push('Envelope inputs must be an object with a valid mode.');
  } else {
    const inputBytes = utf8ByteLength(envelope.inputs.value);
    if (inputBytes > maxInputBytes) {
      errors.push(`Envelope inline inputs (${inputBytes} bytes) exceed maximum limit (${maxInputBytes} bytes). Use artifact_ref transport.`);
    }
    if (containsBrainDumpPayload(envelope.inputs.value)) {
      errors.push('Envelope inputs must not contain full Brain dumps; pass only bounded node inputs or artifact references.');
    }
    if (Array.isArray(envelope.inputs.artifactRefs) && typeof artifactAuthorizer === 'function') {
      const effectiveOwner = ownerSubject || envelope.ownerSubject || null;
      for (const ref of envelope.inputs.artifactRefs) {
        if (!artifactAuthorizer(ref, effectiveOwner)) {
          errors.push(`Artifact reference "${typeof ref === 'string' ? ref : ref?.id || 'unknown'}" is not authorized for owner.`);
        }
      }
    }
  }
  if (containsEmbeddedCredentials(envelope)) {
    errors.push('Execution envelope must never contain provider credentials, bearer tokens, or raw secrets.');
  }
  if (envelope.fmrl !== null && envelope.fmrl !== undefined) {
    const fmrlCheck = validateFmrlInheritance(envelope.fmrl, parentFmrl);
    if (!fmrlCheck.valid) {
      errors.push(...fmrlCheck.errors);
    }
  }

  return { valid: errors.length === 0, errors };
}

/**
 * Builds a bounded, correlated execution receipt (`atax-workflow-execution-v1`).
 */
export function createExecutionReceipt({
  dispatchId,
  workflowId,
  runId,
  nodeId,
  workerId,
  status,
  attempt = 1,
  fenceToken = 1,
  startedAt = new Date().toISOString(),
  completedAt = new Date().toISOString(),
  output = null,
  outputMode = 'inline',
  artifactRefs = [],
  error = null,
  evidence = [],
  children = [],
  fmrlReceipt = null,
  gravity = null,
}) {
  const safeStatus = RECEIPT_STATUSES.includes(status) ? status : 'failed';
  const redactedOutput = output === undefined ? null : redactSecretFields(output);
  const boundedOutput = utf8ByteLength(redactedOutput) > MAX_RECEIPT_OUTPUT_BYTES
    ? summarizeBoundedValue(redactedOutput, 2048)
    : redactedOutput;

  const safeError = error
    ? {
        code: String(error.code || 'REMOTE_EXECUTION_FAILED').slice(0, 80),
        message: String(redactSecretFields(String(error.message || 'Remote execution failed.'))).slice(0, 500),
        retryable: Boolean(error.retryable),
      }
    : null;

  return {
    protocol: DISTRIBUTED_WORKFLOW_PROTOCOL,
    dispatchId: String(dispatchId || ''),
    workflowId: String(workflowId || ''),
    runId: String(runId || ''),
    nodeId: String(nodeId || ''),
    workerId: String(workerId || ''),
    status: safeStatus,
    attempt: Math.max(1, Math.floor(Number(attempt) || 1)),
    fenceToken: Math.max(1, Math.floor(Number(fenceToken) || 1)),
    startedAt: String(startedAt),
    completedAt: completedAt ? String(completedAt) : null,
    output: {
      mode: PAYLOAD_MODES.includes(outputMode) ? outputMode : 'inline',
      value: boundedOutput,
      ...(Array.isArray(artifactRefs) && artifactRefs.length > 0 ? { artifactRefs } : {}),
    },
    error: safeError,
    evidence: (Array.isArray(evidence) ? evidence : []).slice(0, MAX_EVIDENCE_ITEMS),
    children: (Array.isArray(children) ? children : []).slice(0, MAX_CHILD_RECEIPTS),
    ...(fmrlReceipt ? { fmrlReceipt } : {}),
    ...(isObj(gravity)
      ? {
          gravity: {
            profileId: gravity.profileId ? String(gravity.profileId) : null,
            provider: gravity.provider ? String(gravity.provider) : null,
            account: gravity.account ? String(gravity.account) : null,
            resourceId: gravity.resourceId ? String(gravity.resourceId) : null,
            targetClass: gravity.targetClass ? String(gravity.targetClass) : null,
            decisionId: gravity.decisionId ? String(gravity.decisionId) : null,
          },
        }
      : {}),
  };
}

/**
 * Strictly validates an execution receipt returned by a target before committing it.
 */
export function validateExecutionReceipt(
  receipt,
  {
    expectedEnvelope = null,
    expectedWorkerId = null,
    expectedFenceToken = null,
    maxReceiptBytes = MAX_RECEIPT_BYTES,
    maxOutputBytes = MAX_RECEIPT_OUTPUT_BYTES,
    artifactAuthorizer = null,
    ownerSubject = null,
  } = {}
) {
  const errors = [];
  if (!isObj(receipt)) {
    return { valid: false, errors: ['Execution receipt must be an object.'] };
  }
  if (receipt.protocol !== DISTRIBUTED_WORKFLOW_PROTOCOL) {
    errors.push(`Unsupported receipt protocol "${receipt.protocol}"; expected "${DISTRIBUTED_WORKFLOW_PROTOCOL}".`);
  }
  if (!RECEIPT_STATUSES.includes(receipt.status)) {
    errors.push(`Unsupported receipt status "${receipt.status}".`);
  }
  for (const field of ['dispatchId', 'workflowId', 'runId', 'nodeId', 'workerId']) {
    if (typeof receipt[field] !== 'string' || !receipt[field].trim()) {
      errors.push(`Receipt field "${field}" must be a non-empty string.`);
    }
  }
  if (expectedEnvelope) {
    if (receipt.dispatchId !== expectedEnvelope.dispatchId) {
      errors.push(`Receipt dispatchId "${receipt.dispatchId}" does not match expected "${expectedEnvelope.dispatchId}".`);
    }
    if (receipt.workflowId !== expectedEnvelope.workflowId) {
      errors.push(`Receipt workflowId "${receipt.workflowId}" does not match expected "${expectedEnvelope.workflowId}".`);
    }
    if (receipt.runId !== expectedEnvelope.runId) {
      errors.push(`Receipt runId "${receipt.runId}" does not match expected "${expectedEnvelope.runId}".`);
    }
    if (receipt.nodeId !== expectedEnvelope.nodeId) {
      errors.push(`Receipt nodeId "${receipt.nodeId}" does not match expected "${expectedEnvelope.nodeId}".`);
    }
  }
  if (expectedWorkerId && receipt.workerId !== expectedWorkerId) {
    errors.push(`Receipt workerId "${receipt.workerId}" does not match assigned worker "${expectedWorkerId}".`);
  }
  if (expectedFenceToken !== null && expectedFenceToken !== undefined && Number(receipt.fenceToken) !== Number(expectedFenceToken)) {
    errors.push(`Stale fence token in receipt (${receipt.fenceToken}); expected ${expectedFenceToken}.`);
  }
  if (containsEmbeddedCredentials(receipt)) {
    errors.push('Execution receipt must not contain raw credentials or secrets.');
  }
  const receiptBytes = utf8ByteLength(receipt);
  if (receiptBytes > maxReceiptBytes) {
    errors.push(`Execution receipt (${receiptBytes} bytes) exceeds maximum size (${maxReceiptBytes} bytes).`);
  }
  if (isObj(receipt.output)) {
    const outBytes = utf8ByteLength(receipt.output.value);
    if (outBytes > maxOutputBytes) {
      errors.push(`Receipt output (${outBytes} bytes) exceeds maximum size (${maxOutputBytes} bytes).`);
    }
    if (Array.isArray(receipt.output.artifactRefs) && typeof artifactAuthorizer === 'function') {
      for (const ref of receipt.output.artifactRefs) {
        if (!artifactAuthorizer(ref, ownerSubject)) {
          errors.push(`Receipt artifact reference "${typeof ref === 'string' ? ref : ref?.id || 'unknown'}" failed owner authorization.`);
        }
      }
    }
  }

  return { valid: errors.length === 0, errors };
}

/**
 * Computes proportional least-used placement score matching `server/ataxWorkerBalancer.ts`.
 * Lower score = preferred target.
 */
export function computeTargetPlacementScore(target) {
  const windowInv = Math.max(0, Number(target.usageWindowInvocations ?? 0) || 0);
  const windowUnits = Math.max(0, Number(target.usageWindowUnits ?? 0) || 0);
  const active = Math.max(0, Number(target.activeInvocations ?? 0) || 0);
  const weight = Math.max(0.001, Number(target.dispatchWeight ?? 1) || 1);
  const maxConc = Math.max(1, Math.floor(Number(target.maxConcurrency ?? 1) || 1));
  return Number(((Math.max(windowInv, windowUnits) + active) / weight / maxConc).toFixed(6));
}

/**
 * Evaluates fleet placement for a single workflow node without a central global scheduler.
 *
 * Placement modes:
 *  - local_only: execute in coordinator
 *  - remote_preferred: pick best eligible remote target, fall back locally if fallbackLocal !== false
 *  - remote_required: pick best eligible remote target, fail clearly if none eligible
 *  - automatic: pick remote if eligible target matches requirements & is healthier/less loaded, otherwise local
 */
export function selectExecutionPlacement({
  placement = {},
  targets = [],
  ownerSubject = null,
  estimatedDurationSeconds = null,
  excludeWorkerIds = [],
  nowMs = Date.now(),
} = {}) {
  const mode = PLACEMENT_MODES.includes(placement?.mode) ? placement.mode : 'local_only';
  const fallbackLocal = placement?.fallbackLocal !== false;
  const requiredCapabilities = Array.isArray(placement?.requiredCapabilities)
    ? placement.requiredCapabilities.map((c) => String(c).trim()).filter(Boolean)
    : [];
  const requiredPlatform = placement?.platform ? String(placement.platform).trim().toLowerCase() : null;
  const normalizedRequiredPlatform = requiredPlatform === 'macos' ? 'darwin' : requiredPlatform;
  const requiredRuntime = placement?.runtime ? String(placement.runtime).trim().toLowerCase() : null;
  const requiredTargetClass = placement?.targetClass && TARGET_CLASSES.includes(placement.targetClass)
    ? placement.targetClass
    : null;
  const preferredWorkerId = placement?.workerId ? String(placement.workerId).trim() : null;
  const preferredRegion = placement?.region ? String(placement.region).trim().toLowerCase() : null;
  const excluded = new Set((Array.isArray(excludeWorkerIds) ? excludeWorkerIds : []).map(String));

  if (mode === 'local_only') {
    return {
      ok: true,
      location: 'local',
      mode,
      target: null,
      reason: 'local_only placement requested',
      rejectedCandidates: [],
    };
  }

  const eligible = [];
  const rejectedCandidates = [];

  for (const rawTarget of Array.isArray(targets) ? targets : []) {
    const target = rawTarget?.workerId && rawTarget?.targetClass && rawTarget?.protocolVersions
      ? rawTarget
      : normalizeExecutionTarget(rawTarget, { nowMs });
    if (!target) continue;

    const reasons = [];
    if (excluded.has(target.workerId)) reasons.push('excluded_worker');
    if (preferredWorkerId && target.workerId !== preferredWorkerId) reasons.push('worker_id_mismatch');
    if (target.disabled) reasons.push('disabled');
    if (target.draining) reasons.push('draining');
    if (!target.heartbeatFresh) reasons.push('heartbeat_stale');
    if (target.backgroundRestricted && !['available', 'foreground_active', 'foreground_service', 'bg_task_bounded'].includes(target.availabilityState)) {
      reasons.push(`mobile_unavailable:${target.availabilityState}`);
    }
    if (!target.online) reasons.push(`offline_or_unavailable:${target.availabilityState}`);
    if (target.activeInvocations >= target.maxConcurrency) {
      reasons.push(`concurrency_exhausted:${target.activeInvocations}/${target.maxConcurrency}`);
    }
    if (!target.protocolVersions.includes(DISTRIBUTED_WORKFLOW_PROTOCOL)) {
      reasons.push('protocol_incompatible');
    }
    if (requiredTargetClass && target.targetClass !== requiredTargetClass) {
      reasons.push(`target_class_mismatch:${target.targetClass}`);
    }
    if (normalizedRequiredPlatform && target.platform !== normalizedRequiredPlatform) {
      reasons.push(`platform_mismatch:${target.platform || 'unknown'}`);
    }
    if (requiredRuntime && String(target.runtime || '').toLowerCase() !== requiredRuntime) {
      reasons.push(`runtime_mismatch:${target.runtime || 'unknown'}`);
    }
    if (ownerSubject && target.ownerSubject && target.ownerSubject !== ownerSubject) {
      reasons.push('owner_unauthorized');
    }
    if (estimatedDurationSeconds && target.maxExecutionSeconds && estimatedDurationSeconds > target.maxExecutionSeconds) {
      reasons.push(`duration_exceeds_platform_limit:${target.maxExecutionSeconds}s`);
    }
    for (const reqCap of requiredCapabilities) {
      if (!target.capabilities.includes(reqCap)) {
        reasons.push(`missing_capability:${reqCap}`);
      }
    }

    if (reasons.length > 0) {
      rejectedCandidates.push({ workerId: target.workerId, targetClass: target.targetClass, reasons });
      continue;
    }

    const baseScore = computeTargetPlacementScore(target);
    const regionBonus = preferredRegion && target.region && target.region.toLowerCase() === preferredRegion ? -0.05 : 0;
    const mobilePenalty = target.backgroundRestricted ? 0.1 : 0;
    eligible.push({
      target,
      score: Number((baseScore + regionBonus + mobilePenalty).toFixed(6)),
    });
  }

  eligible.sort((a, b) => {
    if (a.score !== b.score) return a.score - b.score;
    if (a.target.activeInvocations !== b.target.activeInvocations) {
      return a.target.activeInvocations - b.target.activeInvocations;
    }
    return a.target.workerId.localeCompare(b.target.workerId);
  });

  if (eligible.length > 0) {
    const chosen = eligible[0];
    return {
      ok: true,
      location: 'remote',
      mode,
      target: chosen.target,
      score: chosen.score,
      eligibleCount: eligible.length,
      reason: `selected ${chosen.target.targetClass}:${chosen.target.workerId} (score=${chosen.score})`,
      rejectedCandidates,
    };
  }

  if (mode === 'remote_required') {
    return {
      ok: false,
      location: null,
      mode,
      target: null,
      code: 'NO_ELIGIBLE_REMOTE_TARGET',
      reason: 'No eligible remote execution target matched node requirements.',
      rejectedCandidates,
    };
  }

  if (mode === 'remote_preferred' && !fallbackLocal) {
    return {
      ok: false,
      location: null,
      mode,
      target: null,
      code: 'NO_ELIGIBLE_REMOTE_TARGET',
      reason: 'No eligible remote execution target available and local fallback is disabled.',
      rejectedCandidates,
    };
  }

  return {
    ok: true,
    location: 'local',
    mode,
    target: null,
    fallback: true,
    reason: mode === 'remote_preferred'
      ? 'No eligible remote target available; falling back to local execution per policy.'
      : 'Automatic placement selected local execution (no eligible remote target).',
    rejectedCandidates,
  };
}


/**
 * Builds a compact transactional outbox wake-up reference.
 * Strictly carries small identifiers (runId, dispatchId, nodeId, targetClass,
 * gravityProfileId, correlationId) — NEVER full workflow definitions or large payloads.
 */
export function createOutboxEventRef({
  eventId = createDispatchId('evt_'),
  ownerId,
  eventType,
  workflowId,
  runId,
  dispatchId = null,
  nodeId = null,
  targetClass = null,
  gravityProfileId = null,
  correlationId = null,
  idempotencyKey = null,
  nowMs = Date.now(),
}) {
  if (!OUTBOX_EVENT_TYPES.includes(eventType)) {
    throw new Error(`Unsupported outbox eventType "${eventType}".`);
  }
  const safeIdem =
    typeof idempotencyKey === 'string' && idempotencyKey.trim()
      ? idempotencyKey.trim()
      : `${eventType}:${runId}:${dispatchId || nodeId || 'root'}`;
  return {
    eventId: String(eventId),
    ownerId: String(ownerId || ''),
    eventType,
    workflowId: String(workflowId || ''),
    runId: String(runId || ''),
    dispatchId: dispatchId ? String(dispatchId) : null,
    nodeId: nodeId ? String(nodeId) : null,
    targetClass: targetClass && TARGET_CLASSES.includes(targetClass) ? targetClass : null,
    gravityProfileId: gravityProfileId ? String(gravityProfileId) : null,
    correlationId: correlationId ? String(correlationId) : null,
    idempotencyKey: safeIdem,
    status: 'pending',
    claimedBy: null,
    leaseExpiresAt: null,
    deliveryAttempts: 0,
    createdAt: new Date(nowMs).toISOString(),
    processedAt: null,
  };
}
