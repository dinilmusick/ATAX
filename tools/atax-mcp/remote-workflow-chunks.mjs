function isObj(v) { return Boolean(v && typeof v === 'object' && !Array.isArray(v)); }

export const CANONICAL_CHUNK_TARGET_CLASSES = new Set([
  'remote_device',
  'cloud_remote',
  'non_repo_ci',
  'cloud_sandbox',
  'persistent_hosting',
]);

const TARGET_CLASS_ALIASES = Object.freeze({
  remote_device: 'remote_device',
  local_worker: 'remote_device',
  local_daemon: 'remote_device',
  atax_remote: 'remote_device',
  cloud_remote: 'cloud_remote',
  cloud_compute: 'cloud_remote',
  cloud_worker: 'cloud_remote',
  non_repo_ci: 'non_repo_ci',
  ci_runner: 'non_repo_ci',
  external_ci: 'non_repo_ci',
  ci: 'non_repo_ci',
  cloud_sandbox: 'cloud_sandbox',
  sandbox: 'cloud_sandbox',
  persistent_hosting: 'persistent_hosting',
});

export const REMOTE_CHUNK_CAPABILITY_ENDPOINTS = new Set([
  'atax_remote_apps_list',
  'atax_remote_mcp_discover',
  'atax_remote_mcp_call',
  'atax_compute_remote_job_submit',
  'atax_compute_local_job_submit',
  'atax_compute_remote_native_apps_list',
  'atax_compute_remote_apps_list',
  'atax_compute_remote_local_mcp_discover',
  'atax_compute_remote_local_mcp_call',
  'atax_compute_remote_native_app_launch',
  'atax_compute_remote_app_deploy',
  'atax_compute_remote_app_lifecycle',
  'atax_compute_remote_android_apps_list',
  'atax_compute_remote_android_app_launch',
  'atax_compute_remote_android_open_url',
  'atax_compute_remote_android_accessibility_status',
  'atax_compute_remote_android_accessibility_command',
  'atax_compute_remote_ios_open_url',
  'atax_compute_remote_ios_run_shortcut',
  'atax_compute_remote_ios_notify',
]);

export const PURE_IN_CHUNK_NODE_KINDS = new Set([
  'transform', 'passthrough', 'merge', 'output', 'script', 'branch', 'eval',
]);

export function normalizeChunkTargetClass(raw) {
  if (typeof raw !== 'string') return null;
  const key = raw.trim().toLowerCase();
  if (!key) return null;
  return TARGET_CLASS_ALIASES[key] || (CANONICAL_CHUNK_TARGET_CLASSES.has(key) ? key : null);
}

export function extractNodeTargetWorkerId(node) {
  const inp = isObj(node?.input) ? node.input : (isObj(node?.config) ? node.config : {});
  for (const c of [
    node?.placement?.workerId,
    node?.workerId,
    node?.targetWorkerId,
    node?.target_worker_id,
    inp.workerId,
    inp.worker_id,
    inp.preferredWorkerId,
    inp.preferred_worker_id,
    node?.metadata?.workerId,
  ]) {
    if (typeof c === 'string' && c.trim()) return c.trim();
  }
  return null;
}

export function isRemoteChunkEligibleNode(node) {
  if (!node || typeof node !== 'object') return false;
  if (normalizeChunkTargetClass(node.placement?.targetClass) === 'remote_device') return true;
  const kind = String(node.kind || node.type || '').trim().toLowerCase();
  const remoteOperation = String(node.operation || node.input?.operation || '').trim().toLowerCase();
  if (
    kind === 'remote_workflow' &&
    ['launch_application', 'remote.app.launch_application'].includes(remoteOperation)
  ) {
    return Boolean(extractNodeTargetWorkerId(node));
  }
  const ep = String(node.endpointId || node.endpoint_id || '').trim();
  if (ep && (REMOTE_CHUNK_CAPABILITY_ENDPOINTS.has(ep) || ep.startsWith('atax_remote_') || ep.startsWith('atax_compute_remote_') || ep.startsWith('atax_compute_local_'))) {
    return true;
  }
  return kind === 'storage_volume' && Boolean(extractNodeTargetWorkerId(node));
}

const REPO_OR_BURROW_PREFIXES = [
  'atax_github_',
  'atax_terra_',
  'atax_compute_app_',
];

export function isRepoOrBurrowNode(node) {
  const kind = String(node?.kind || node?.type || 'capability_endpoint').toLowerCase();
  const ep = String(node?.endpointId || node?.endpoint_id || '').trim().toLowerCase();
  if (ep.startsWith('atax_github_codespace_')) return false;
  if (ep.startsWith('atax_terra_burrow_ci_')) return false;
  if (kind === 'terra_burrow') return true;
  return REPO_OR_BURROW_PREFIXES.some((prefix) => ep.startsWith(prefix));
}

export function classifyNodeComputeDestination(node, planNode = null, { externalOnly = false } = {}) {
  const kind = String(node?.kind || node?.type || 'capability_endpoint').toLowerCase();
  const isPureGlue = PURE_IN_CHUNK_NODE_KINDS.has(kind);
  const inp = isObj(node?.input) ? node.input : (isObj(node?.config) ? node.config : {});
  const ep = String(node?.endpointId || node?.endpoint_id || '').trim();
  const workerId = extractNodeTargetWorkerId(node);
  const providerHint = String(node?.placement?.provider || inp.provider || planNode?.provider || '').trim() || null;
  const forbidCi = isRepoOrBurrowNode(node);
  const requestedTargetClass = String(node?.placement?.targetClass || planNode?.targetClass || '').trim().toLowerCase();
  if (!externalOnly && String(node?.placement?.mode || '').trim().toLowerCase() === 'local_only') {
    return {
      targetClass: 'local_only',
      providerHint,
      workerId,
      destinationKey: `local_only:${node.id}`,
      isPureGlue: false,
      localOnly: true,
    };
  }
  const requestedProvider = String(providerHint || '').trim().toLowerCase();
  if (
    ['cloudflare_worker', 'serverless', 'control_plane', 'atax_deployment'].includes(requestedTargetClass) ||
    ['cloudflare_workers', 'atax_deployment'].includes(requestedProvider)
  ) {
    const err = new Error('CONTROL_PLANE_WORKLOAD_EXECUTION_FORBIDDEN: Cloudflare Workers and ATAX deployments are control-plane only.');
    err.code = 'CONTROL_PLANE_WORKLOAD_EXECUTION_FORBIDDEN';
    throw err;
  }

  let targetClass = normalizeChunkTargetClass(node?.placement?.targetClass)
    || normalizeChunkTargetClass(planNode?.targetClass);

  if (!targetClass) {
    if (isRemoteChunkEligibleNode(node)) {
      targetClass = 'remote_device';
    } else if (ep.startsWith('atax_ci_') || ep.startsWith('atax_terra_burrow_ci_') || ep.startsWith('atax_browser_test_') || ep.startsWith('atax_fmrl_')) {
      targetClass = 'non_repo_ci';
    } else if (kind === 'ferna_furnace' || ep.startsWith('atax_ferna_') || ep.startsWith('atax_github_codespace_')) {
      targetClass = 'cloud_sandbox';
    } else if (kind === 'terra_burrow' || ep.startsWith('atax_terra_') || ep.startsWith('atax_compute_app_')) {
      targetClass = 'persistent_hosting';
    } else {
      targetClass = 'remote_device';
    }
  }

  // Repos & burrows must never be routed to CI unless explicitly overridden via placement.targetClass
  if (forbidCi && targetClass === 'non_repo_ci' && !node?.placement?.targetClass) {
    targetClass = 'remote_device';
  }

  const destinationKey = targetClass === 'remote_device'
    ? `remote_device:${workerId || 'pool'}`
    : `${targetClass}:${providerHint || 'pool'}`;

  return {
    targetClass,
    explicitTargetClass: Boolean(requestedTargetClass),
    destinationKey,
    workerId: targetClass === 'remote_device' ? workerId : null,
    providerHint,
    isPureGlue,
    forbidCi,
  };
}

export function mapEndpointToRemoteOp(node) {
  const kind = String(node?.kind || node?.type || '').trim().toLowerCase();
  const raw = isObj(node?.input) ? node.input : (isObj(node?.config) ? node.config : {});
  if (kind === 'remote_workflow') {
    const remoteWorkflowOperation = String(node?.operation || raw.operation || '').trim().toLowerCase();
    if (remoteWorkflowOperation === 'launch_application' || remoteWorkflowOperation === 'remote.app.launch_application') {
      return 'remote.app.launch_application';
    }
  }
  const ep = String(node?.endpointId || node?.endpoint_id || '').trim();
  if (ep === 'atax_remote_apps_list' || ep === 'atax_compute_remote_native_apps_list' || ep === 'atax_compute_remote_apps_list') return 'apps.list';
  if (ep === 'atax_remote_mcp_discover' || ep === 'atax_compute_remote_local_mcp_discover') return 'mcp.discover';
  if (ep === 'atax_remote_mcp_call' || ep === 'atax_compute_remote_local_mcp_call') return 'mcp.call';
  if (ep === 'atax_compute_remote_job_submit' || ep === 'atax_compute_local_job_submit') return 'command';
  if (ep === 'atax_compute_remote_native_app_launch') return 'native_app.launch';
  if (ep === 'atax_compute_remote_android_apps_list') return 'android.list_apps';
  if (ep === 'atax_compute_remote_android_app_launch') return 'android.launch_app';
  if (ep === 'atax_compute_remote_android_open_url') return 'android.open_url';
  if (ep === 'atax_compute_remote_android_accessibility_status') return 'android.accessibility_status';
  if (ep === 'atax_compute_remote_android_accessibility_command') return 'android.accessibility_command';
  if (ep === 'atax_compute_remote_ios_open_url') return 'ios.open_url';
  if (ep === 'atax_compute_remote_ios_run_shortcut') return 'ios.run_shortcut';
  if (ep === 'atax_compute_remote_ios_notify') return 'ios.notify';
  return typeof raw.operation === 'string' ? raw.operation : null;
}

export function synthesizeCommandFromSteps(rawInput) {
  if (!isObj(rawInput)) return null;
  if (typeof rawInput.command === 'string' && rawInput.command.trim()) {
    return rawInput.command;
  }
  if (!Array.isArray(rawInput.steps) || rawInput.steps.length === 0) return null;
  const stepCmds = [];
  for (const step of rawInput.steps) {
    if (isObj(step)) {
      const cmd = typeof step.cmd === 'string' ? step.cmd.trim() : (typeof step.command === 'string' ? step.command.trim() : '');
      if (cmd) {
        const label = typeof step.name === 'string' && step.name.trim()
          ? `# step: ${step.name.trim().replace(/[\r\n]+/g, ' ')}\n`
          : '';
        stepCmds.push(`${label}${cmd}`);
      }
    }
  }
  if (stepCmds.length === 0) return null;
  return `set -e\n${stepCmds.join('\n')}`;
}

export function normalizeRemoteDispatchInputs(node, rawInputs, targetClass = 'remote_device') {
  let copy = isObj(rawInputs) ? { ...rawInputs } : {};
  const op = mapEndpointToRemoteOp(node);
  const isRemote = normalizeChunkTargetClass(targetClass) === 'remote_device';
  if (isRemote) {
    if (op === 'remote.app.launch_application') {
      const rawRequest = isObj(copy.request) ? copy.request : copy;
      const request = { ...rawRequest };
      delete request.operation;
      delete request.workerId;
      delete request.worker_id;
      copy = { operation: op, request };
    } else if (op && !copy.operation) {
      copy.operation = op;
    }
    if (op === 'command' && !(typeof copy.command === 'string' && copy.command.trim())) {
      const synthesized = synthesizeCommandFromSteps(copy);
      if (synthesized) copy.command = synthesized;
    }
  } else if (
    op &&
    copy.operation === op &&
    !(isObj(node?.input) && node.input.operation === op) &&
    !(isObj(node?.config) && node.config.operation === op)
  ) {
    delete copy.operation;
  }
  return copy;
}

export function toWorkflowChunkNodeSpec(node, { targetClass = 'remote_device' } = {}) {
  const rawInput = isObj(node?.input) ? node.input : (isObj(node?.config) ? node.config : {});
  const op = mapEndpointToRemoteOp(node);
  const isRemote = normalizeChunkTargetClass(targetClass) === 'remote_device';
  return {
    id: node.id,
    kind: node.kind || node.type || 'capability_endpoint',
    label: node.label || node.name || node.id,
    ...(node.capabilityCategory || node.category ? { capabilityCategory: node.capabilityCategory || node.category } : {}),
    capabilityId: node.capabilityId || node.capability_id || null,
    endpointId: node.endpointId || node.endpoint_id || null,
    operation: isRemote ? op : (typeof rawInput.operation === 'string' ? rawInput.operation : null),
    ...(node.expression !== undefined ? { expression: node.expression } : {}),
    ...(node.code !== undefined ? { code: node.code } : {}),
    input: normalizeRemoteDispatchInputs(node, rawInput, targetClass),
    inputBindings: isObj(node.inputBindings) ? node.inputBindings : null,
    timeoutMs: Number(node.timeoutMs) || 30_000,
    continueOnError: Boolean(node.continueOnError),
  };
}
export { toWorkflowChunkNodeSpec as toRemoteChunkNodeSpec };

function defaultProviderForTargetClass(targetClass) {
  if (targetClass === 'remote_device') return 'atax_remote';
  if (targetClass === 'non_repo_ci') return 'external_ci';
  if (targetClass === 'cloud_sandbox') return 'cloud_sandbox';
  if (targetClass === 'cloud_remote') return 'cloud_remote';
  if (targetClass === 'persistent_hosting') return 'persistent_hosting';
  return 'cloudflare';
}

export function coalesceWorkflowChunks({ definitionSnapshot, decomposition, resolveGravityProfile, minChunkSize = 2, externalOnly = false }) {
  const nodes = Array.isArray(definitionSnapshot?.nodes) ? definitionSnapshot.nodes : [];
  const edges = Array.isArray(definitionSnapshot?.edges) ? definitionSnapshot.edges : [];
  const readyNodes = Array.isArray(decomposition?.readyNodes) ? decomposition.readyNodes : [];
  const plannedNodes = Array.isArray(decomposition?.nodes) ? decomposition.nodes : (Array.isArray(decomposition?.plannedNodes) ? decomposition.plannedNodes : []);
  const policy = isObj(definitionSnapshot?.policy) ? definitionSnapshot.policy : {};
  if (readyNodes.length === 0 || nodes.length < minChunkSize) return { chunks: [], unchunkedReadyNodes: readyNodes };

  const nodeById = new Map(nodes.map((n) => [n.id, n]));
  const planById = new Map(plannedNodes.map((p) => [p.nodeId, p]));
  const destById = new Map(nodes.map((n) => [n.id, classifyNodeComputeDestination(n, planById.get(n.id), { externalOnly })]));
  const completedSet = new Set(Array.isArray(decomposition?.completedNodeIds) ? decomposition.completedNodeIds : []);
  const pendingSet = new Set(plannedNodes.filter((p) => p.state === 'in_progress' || p.state === 'pending' || p.state === 'dispatched').map((p) => p.nodeId));

  const destinations = [];
  const seenDest = new Set();
  for (const r of readyNodes) {
    const d = destById.get(r.nodeId);
    if (!d || d.isPureGlue || d.localOnly) continue;
    const rawNode = nodeById.get(r.nodeId);
    if (!seenDest.has(d.destinationKey)) {
      seenDest.add(d.destinationKey);
      destinations.push(d);
    }
  }
  destinations.sort((a, b) => a.destinationKey.localeCompare(b.destinationKey));

  const assigned = new Set();
  const chunks = [];
  for (const dest of destinations) {
    const chunkSet = new Set();
    const order = [];
    for (const r of readyNodes) {
      if (assigned.has(r.nodeId)) continue;
      const d = destById.get(r.nodeId);
      if (d && !d.isPureGlue && !d.localOnly && d.destinationKey === dest.destinationKey) {
        chunkSet.add(r.nodeId);
        order.push(r.nodeId);
      }
    }
    let progressed = true;
    while (progressed) {
      progressed = false;
      for (const p of plannedNodes) {
        const nid = p.nodeId;
        if (chunkSet.has(nid) || assigned.has(nid) || completedSet.has(nid) || pendingSet.has(nid)) continue;
        const d = destById.get(nid);
        if (!d) continue;
        const sameDest = !d.isPureGlue && !d.localOnly && d.destinationKey === dest.destinationKey;
        if (!sameDest && !d.isPureGlue) continue;
        const deps = Array.isArray(p.dependencies) ? p.dependencies : (Array.isArray(p.dependsOn) ? p.dependsOn : []);
        if (deps.length > 0 && deps.every((dep) => completedSet.has(dep) || chunkSet.has(dep)) && deps.some((dep) => chunkSet.has(dep))) {
          chunkSet.add(nid);
          order.push(nid);
          progressed = true;
        }
      }
    }
    if (order.length >= minChunkSize) {
      for (const nid of order) assigned.add(nid);
      const chunkNodes = order.map((nid) => toWorkflowChunkNodeSpec(nodeById.get(nid), { targetClass: dest.targetClass }));
      const chunkEdges = edges.filter((e) => chunkSet.has(e.source || e.from) && chunkSet.has(e.target || e.to));
      const totalTimeoutMs = Math.min(300_000, chunkNodes.reduce((s, cn) => s + (Number(cn.timeoutMs) || 30_000), 10_000));
      const anchor = nodeById.get(order[0]);
      const defaultProfile = dest.targetClass === 'remote_device' ? 'local_first_low_cost' : 'balanced';
      const gravityProfile = typeof resolveGravityProfile === 'function' ? resolveGravityProfile(anchor, policy) : defaultProfile;
      const safeDest = (dest.workerId || dest.destinationKey).replace(/[^a-zA-Z0-9_-]+/g, '_').slice(0, 32);
      chunks.push({
        chunkId: `chunk_${safeDest}_${order[0]}`,
        workerId: dest.workerId,
        targetClass: dest.targetClass,
        explicitTargetClass: Boolean(dest.explicitTargetClass),
        destinationKey: dest.destinationKey,
        providerHint: dest.providerHint,
        nodeOrder: order,
        nodes: chunkNodes,
        edges: chunkEdges,
        timeoutMs: totalTimeoutMs,
        maxAttempts: Math.max(1, ...order.map((nid) => Number(planById.get(nid)?.budgets?.maxAttempts || 1))),
        leaseSeconds: Math.max(60, Math.ceil(totalTimeoutMs / 1000) + 30),
        confirmationSatisfied: order.every((nid) => !planById.get(nid)?.confirmationRequired || planById.get(nid)?.confirmationSatisfied),
        gravityProfile,
      });
    }
  }
  return { chunks, unchunkedReadyNodes: readyNodes.filter((r) => !assigned.has(r.nodeId)) };
}
export { coalesceWorkflowChunks as coalesceRemoteWorkflowChunks };

export function buildChunkDispatchArtifacts({ chunk, workflow, run, principal, inputs = {}, rootFmrl = null, gravityDecision = null, sessionContext = null, nowMs = Date.now(), helpers }) {
  const { createDispatchId, spawnChildEnvelope, createExecutionEnvelope, validateExecutionEnvelope, buildIdempotencyKey, buildLogicalIdempotencyKey, createOutboxEventRef } = helpers;
  const sRes = gravityDecision?.selected || null;
  const targetClass = normalizeChunkTargetClass(chunk.targetClass) || 'remote_device';
  const dispatchId = createDispatchId();
  const childFmrl = rootFmrl ? spawnChildEnvelope(rootFmrl, { subtaskKey: `${workflow.id}:${chunk.chunkId}`, childRunId: `${run.id}:${chunk.chunkId}` }) : { ok: false, envelope: null };
  const originDeploymentId = String(workflow?.originDeploymentId || workflow?.registeredFromDeploymentId || workflow?.metadata?.originDeploymentId || '').trim() || null;
  const targetAppUrl = String(sRes?.appUrl || sRes?.metadata?.appUrl || sRes?.endpointIdentity || '').trim();
  const safeTargetAppUrl = targetAppUrl.startsWith('http://') || targetAppUrl.startsWith('https://') ? targetAppUrl : null;
  const gravityMeta = {
    profileId: gravityDecision?.profileId || chunk.gravityProfile,
    provider: sRes?.provider || chunk.providerHint || defaultProviderForTargetClass(targetClass),
    account: sRes?.account || sRes?.accountId || sRes?.metadata?.accountAlias || null,
    resourceId: sRes?.resourceId || sRes?.id || chunk.workerId || chunk.destinationKey || targetClass,
    targetClass,
    decisionId: gravityDecision?.decisionId || null,
    ...(safeTargetAppUrl ? { targetAppUrl: safeTargetAppUrl } : {}),
    ...(originDeploymentId ? { originDeploymentId } : {}),
  };
  const resolvedWorkerId = chunk.workerId || sRes?.workerId || gravityMeta.resourceId || `${targetClass}:pool`;
  const targetSpec = { class: targetClass, workerId: resolvedWorkerId };
  if (chunk.providerHint) targetSpec.provider = chunk.providerHint;
  const envelope = createExecutionEnvelope({
    dispatchId, workflowId: workflow.id, workflowRevision: run.workflowRevision ?? workflow.revision ?? 1,
    runId: run.id, nodeId: chunk.chunkId, executionKind: 'workflow_chunk',
    target: targetSpec, attempt: 1, fenceToken: 1, timeoutMs: chunk.timeoutMs,
    inputs: { operation: 'workflow.chunk', chunkId: chunk.chunkId, targetClass, destinationKey: chunk.destinationKey || null, workerId: chunk.workerId || null, nodeOrder: chunk.nodeOrder, nodes: chunk.nodes, edges: chunk.edges, workflowInputs: isObj(inputs) ? inputs : {} },
    nodeSpec: { kind: 'workflow_chunk', capabilityCategory: 'stock', capabilityId: 'atax-platform', endpointId: 'atax_workflow_chunk_execute', label: `${targetClass} Chunk (${chunk.nodeOrder.length} nodes -> ${chunk.workerId || chunk.providerHint || 'gravity-pool'})`, timeoutMs: chunk.timeoutMs },
    policy: {
      confirmationSatisfied: chunk.confirmationSatisfied,
      maxAttempts: chunk.maxAttempts,
      leaseSeconds: chunk.leaseSeconds,
      ...(originDeploymentId ? { originDeploymentId } : {}),
      ...(sessionContext?.sessionId ? { sessionId: String(sessionContext.sessionId).trim() } : {}),
      ...(sessionContext?.clientId ? { clientId: String(sessionContext.clientId).trim() } : {}),
      ...(sessionContext?.workingBrainId ? { workingBrainId: String(sessionContext.workingBrainId).trim() } : {}),
    },
    fmrl: childFmrl.ok ? childFmrl.envelope : null, gravity: gravityMeta, ownerSubject: principal.id, nowMs,
  });
  const envCheck = validateExecutionEnvelope(envelope, { parentFmrl: rootFmrl, ownerSubject: principal.id });
  if (!envCheck.valid) { const err = new Error(`Invalid chunk envelope "${chunk.chunkId}": ${envCheck.errors.join(' ')}`); err.code = 'INVALID_ENVELOPE'; throw err; }
  const dispatch = {
    dispatchId, workflowId: workflow.id, runId: run.id, nodeId: chunk.chunkId, ownerId: principal.id, attempt: 1,
    idempotencyKey: buildIdempotencyKey(run.id, chunk.chunkId, 1), logicalKey: buildLogicalIdempotencyKey(run.id, chunk.chunkId),
    targetClass, targetWorkerId: resolvedWorkerId, status: 'pending', fencingToken: 1, envelope,
    fmrlCorrelationId: rootFmrl?.rootRunId || run.id, fmrlDepth: childFmrl.ok ? childFmrl.envelope.depth : 1,
    gravityProfileId: gravityMeta.profileId, selectedProvider: gravityMeta.provider, selectedAccount: gravityMeta.account, selectedResourceId: gravityMeta.resourceId,
    executionEvidence: [`coalesced_nodes:${chunk.nodeOrder.join(',')}`, `target_class:${targetClass}`],
  };
  const outboxEvent = createOutboxEventRef({
    ownerId: principal.id, eventType: 'dispatch.ready', workflowId: workflow.id, runId: run.id, dispatchId, nodeId: chunk.chunkId,
    targetClass, gravityProfileId: gravityMeta.profileId, correlationId: run.correlationId || run.id, idempotencyKey: `dispatch.ready:${dispatchId}`, nowMs,
  });
  return { dispatch, outboxEvent };
}

const SUBREQUEST_SAFE_POLL_BACKOFF_MS = [400, 600, 900, 1200, 1600, 2000, 2500, 3000];

export async function tryExecuteFullRemoteChunk({
  workflow, inputs, confirmed, timeoutMs, idempotencyKey, correlationId, nowMs, context,
  awaitCompletion, allowSingleRemoteChunk = true, db, principal, entityKind, decomposeWorkflowGraph, admitWorkflowRun, dispatchStore,
}) {
  const nodes = Array.isArray(workflow?.definition?.nodes) ? workflow.definition.nodes : [];
  if (nodes.length < 2) return null;
  const probeDecomp = decomposeWorkflowGraph({
    workflow, definitionSnapshot: workflow.definition, runId: 'probe',
    workflowRevision: workflow.revision ?? 1, inputs, completedOutputs: {}, existingDispatches: [], confirmed, nowMs,
  });
  const probe = coalesceWorkflowChunks({ definitionSnapshot: workflow.definition, decomposition: probeDecomp });

  const isSingleRemoteChunk = (
    probe.chunks.length === 1 &&
    probe.chunks[0].targetClass === 'remote_device' &&
    probe.unchunkedReadyNodes.length === 0 &&
    probe.chunks[0].nodeOrder.length === nodes.length
  );

  // Detect heavy or heterogeneous multi-chunk workflows on live distributed runtimes
  // so they are durably admitted to Supabase, decomposed into compatible compute-pool chunks,
  // and broadcast via Supabase outbox events rather than exhausting Cloudflare Worker subrequests (503).
  const isLiveDistributedRuntime = Boolean(
    context?.autoAdmitDistributed === true ||
    workflow?.definition?.policy?.autoDecompose === true ||
    context?.env?.SUPABASE_URL
  );
  const distinctTargets = new Set(
    nodes
       .map((n) => classifyNodeComputeDestination(n))
      .filter((d) => !d.isPureGlue && !d.localOnly)
      .map((d) => d.targetClass)
  );
  const hasLocalOnlyNodes = probe.unchunkedReadyNodes.some((node) => String(node?.placement?.mode || '').trim().toLowerCase() === 'local_only');
  const isHeavyOrHeterogeneous = isLiveDistributedRuntime && !hasLocalOnlyNodes && (
    probe.chunks.length > 1 ||
    distinctTargets.size >= 2 ||
    nodes.length >= 5
  );

  if ((isSingleRemoteChunk && !allowSingleRemoteChunk) || (!isSingleRemoteChunk && !isHeavyOrHeterogeneous)) {
    return null;
  }

  const admitted = await admitWorkflowRun({
    db, principal, workflowId: workflow.id, inputs, confirmed, timeoutMs, idempotencyKey, correlationId, nowMs, context,
  });

  if (!isSingleRemoteChunk || awaitCompletion === false) {
    return {
      ...admitted,
      distributed: {
        executionMode: 'event_driven',
        decomposedChunks: probe.chunks.length,
        targetClasses: Array.from(distinctTargets),
        autoAdmittedForComputePool: true,
      },
    };
  }

  const chunkDispatch = Array.isArray(admitted.dispatches) ? admitted.dispatches[0] : null;
  const chunkDispatchId = chunkDispatch?.dispatchId || (Array.isArray(admitted.initialDispatchIds) ? admitted.initialDispatchIds[0] : null);
  if (!chunkDispatchId) return admitted;

  // Subrequest-safe bounded exponential backoff polling (max 8 Supabase reads)
  // prevents Cloudflare Workers from hitting the 50-subrequest limit / HTTP 503.
  const pollStart = Date.now();
  const maxWaitMs = Math.min(Math.max(3000, Number(timeoutMs) || 12500), 15000);
  let latest = null;
  for (const delayMs of SUBREQUEST_SAFE_POLL_BACKOFF_MS) {
    if (Date.now() - pollStart >= maxWaitMs) break;
    await new Promise((r) => setTimeout(r, Math.min(delayMs, Math.max(100, maxWaitMs - (Date.now() - pollStart)))));
    latest = await dispatchStore.getDispatch(db, { ownerId: principal.id, dispatchId: chunkDispatchId });
    if (latest && (latest.status === 'succeeded' || latest.status === 'failed' || latest.status === 'cancelled')) break;
  }
  if (!latest || (latest.status !== 'succeeded' && latest.status !== 'failed')) return admitted;
  const rawOut = latest.receipt?.output?.value ?? latest.receipt?.output ?? latest.resultSummary;
  const out = isObj(rawOut) ? rawOut : {};
  const steps = Array.isArray(out.steps) && out.steps.length > 0 ? out.steps
    : probe.chunks[0].nodeOrder.map((nid) => ({ nodeId: nid, status: latest.status === 'succeeded' ? 'completed' : 'failed' }));
  return {
    entityKind, workflowId: workflow.id, runId: admitted.runId, workflowKind: workflow.kind, workflowScope: workflow.kind, workflowRevision: workflow.revision,
    status: latest.status === 'succeeded' ? 'completed' : 'failed', steps,
    finalOutputSummary: out.finalOutput !== undefined ? out.finalOutput : out,
    distributed: {
      executionMode: 'workflow_chunk',
      targetClass: 'remote_device',
      workerId: chunkDispatch?.targetWorkerId || latest.targetWorkerId || probe.chunks[0].workerId || null,
      dispatchId: chunkDispatchId,
      chunkId: chunkDispatch?.nodeId || latest.nodeId || probe.chunks[0].chunkId,
      coalescedNodes: probe.chunks[0].nodeOrder,
      provider: chunkDispatch?.selectedProvider || latest.selectedProvider || 'atax_remote',
    },
    checkpoints: [], failure: latest.status === 'failed' ? { message: latest.errorMessage || out.error || 'Remote workflow chunk failed.' } : null,
    startedAt: new Date(pollStart).toISOString(), completedAt: new Date().toISOString(), durationMs: Date.now() - pollStart,
  };
}
