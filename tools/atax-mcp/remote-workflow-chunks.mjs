function isObj(v) { return Boolean(v && typeof v === 'object' && !Array.isArray(v)); }

export const REMOTE_CHUNK_CAPABILITY_ENDPOINTS = new Set([
  'atax_remote_apps_list',
  'atax_remote_mcp_discover',
  'atax_remote_mcp_call',
  'atax_compute_remote_job_submit',
]);

export const PURE_IN_CHUNK_NODE_KINDS = new Set([
  'transform', 'passthrough', 'merge', 'output',
]);

export function extractNodeTargetWorkerId(node) {
  const inp = isObj(node?.input) ? node.input : (isObj(node?.config) ? node.config : {});
  for (const c of [node?.placement?.workerId, inp.workerId, inp.worker_id, inp.preferredWorkerId, inp.preferred_worker_id, node?.metadata?.workerId]) {
    if (typeof c === 'string' && c.trim()) return c.trim();
  }
  return null;
}

export function isRemoteChunkEligibleNode(node) {
  if (!node || typeof node !== 'object') return false;
  if (node.placement?.targetClass === 'remote_device') return true;
  const ep = String(node.endpointId || node.endpoint_id || '').trim();
  return Boolean(ep && REMOTE_CHUNK_CAPABILITY_ENDPOINTS.has(ep));
}

export function mapEndpointToRemoteOp(node) {
  const ep = String(node?.endpointId || node?.endpoint_id || '').trim();
  if (ep === 'atax_remote_apps_list') return 'apps.list';
  if (ep === 'atax_remote_mcp_discover') return 'mcp.discover';
  if (ep === 'atax_remote_mcp_call') return 'mcp.call';
  if (ep === 'atax_compute_remote_job_submit') return 'command';
  const raw = isObj(node?.input) ? node.input : (isObj(node?.config) ? node.config : {});
  return typeof raw.operation === 'string' ? raw.operation : null;
}

export function toRemoteChunkNodeSpec(node) {
  const rawInput = isObj(node?.input) ? node.input : (isObj(node?.config) ? node.config : {});
  const op = mapEndpointToRemoteOp(node);
  return {
    id: node.id,
    kind: node.kind || node.type || 'capability_endpoint',
    label: node.label || node.name || node.id,
    capabilityId: node.capabilityId || node.capability_id || null,
    endpointId: node.endpointId || node.endpoint_id || null,
    operation: op,
    input: op && !rawInput.operation ? { ...rawInput, operation: op } : { ...rawInput },
    inputBindings: isObj(node.inputBindings) ? node.inputBindings : null,
    timeoutMs: Number(node.timeoutMs) || 30_000,
    continueOnError: Boolean(node.continueOnError),
  };
}

export function coalesceRemoteWorkflowChunks({ definitionSnapshot, decomposition, resolveGravityProfile, minChunkSize = 2 }) {
  const nodes = Array.isArray(definitionSnapshot?.nodes) ? definitionSnapshot.nodes : [];
  const edges = Array.isArray(definitionSnapshot?.edges) ? definitionSnapshot.edges : [];
  const readyNodes = Array.isArray(decomposition?.readyNodes) ? decomposition.readyNodes : [];
  const plannedNodes = Array.isArray(decomposition?.nodes) ? decomposition.nodes : (Array.isArray(decomposition?.plannedNodes) ? decomposition.plannedNodes : []);
  const policy = isObj(definitionSnapshot?.policy) ? definitionSnapshot.policy : {};
  if (readyNodes.length === 0 || nodes.length < minChunkSize) return { chunks: [], unchunkedReadyNodes: readyNodes };

  const nodeById = new Map(nodes.map((n) => [n.id, n]));
  const planById = new Map(plannedNodes.map((p) => [p.nodeId, p]));
  const completedSet = new Set(Array.isArray(decomposition?.completedNodeIds) ? decomposition.completedNodeIds : []);
  const pendingSet = new Set(plannedNodes.filter((p) => p.state === 'in_progress' || p.state === 'pending' || p.state === 'dispatched').map((p) => p.nodeId));

  const workerIds = [];
  const seenW = new Set();
  for (const r of readyNodes) {
    const n = nodeById.get(r.nodeId);
    if (!n || !isRemoteChunkEligibleNode(n)) continue;
    const wid = extractNodeTargetWorkerId(n);
    if (wid && !seenW.has(wid)) { seenW.add(wid); workerIds.push(wid); }
  }
  workerIds.sort((a, b) => a.localeCompare(b));
  const assigned = new Set();
  const chunks = [];
  for (const wid of workerIds) {
    const chunkSet = new Set();
    const order = [];
    for (const r of readyNodes) {
      if (assigned.has(r.nodeId)) continue;
      const n = nodeById.get(r.nodeId);
      if (n && isRemoteChunkEligibleNode(n) && extractNodeTargetWorkerId(n) === wid) { chunkSet.add(r.nodeId); order.push(r.nodeId); }
    }
    let progressed = true;
    while (progressed) {
      progressed = false;
      for (const p of plannedNodes) {
        const nid = p.nodeId;
        if (chunkSet.has(nid) || assigned.has(nid) || completedSet.has(nid) || pendingSet.has(nid)) continue;
        const n = nodeById.get(nid);
        if (!n) continue;
        const okR = isRemoteChunkEligibleNode(n) && extractNodeTargetWorkerId(n) === wid;
        const okP = PURE_IN_CHUNK_NODE_KINDS.has(n.kind || n.type || '');
        if (!okR && !okP) continue;
        const deps = Array.isArray(p.dependencies) ? p.dependencies : (Array.isArray(p.dependsOn) ? p.dependsOn : []);
        if (deps.length > 0 && deps.every((d) => completedSet.has(d) || chunkSet.has(d)) && deps.some((d) => chunkSet.has(d))) {
          chunkSet.add(nid); order.push(nid); progressed = true;
        }
      }
    }
    if (order.length >= minChunkSize) {
      for (const nid of order) assigned.add(nid);
      const chunkNodes = order.map((nid) => toRemoteChunkNodeSpec(nodeById.get(nid)));
      const chunkEdges = edges.filter((e) => chunkSet.has(e.source || e.from) && chunkSet.has(e.target || e.to));
      const totalTimeoutMs = Math.min(300_000, chunkNodes.reduce((s, cn) => s + (Number(cn.timeoutMs) || 30_000), 10_000));
      const anchor = nodeById.get(order[0]);
      const gravityProfile = typeof resolveGravityProfile === 'function' ? resolveGravityProfile(anchor, policy) : 'local_first_low_cost';
      chunks.push({
        chunkId: `chunk_${wid.replace(/[^a-zA-Z0-9_-]+/g, '_').slice(0, 32)}_${order[0]}`,
        workerId: wid, targetClass: 'remote_device', nodeOrder: order, nodes: chunkNodes, edges: chunkEdges,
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

export function buildChunkDispatchArtifacts({ chunk, workflow, run, principal, inputs = {}, rootFmrl = null, gravityDecision = null, nowMs = Date.now(), helpers }) {
  const { createDispatchId, spawnChildEnvelope, createExecutionEnvelope, validateExecutionEnvelope, buildIdempotencyKey, buildLogicalIdempotencyKey, createOutboxEventRef } = helpers;
  const sRes = gravityDecision?.selected || null;
  const dispatchId = createDispatchId();
  const childFmrl = rootFmrl ? spawnChildEnvelope(rootFmrl, { subtaskKey: `${workflow.id}:${chunk.chunkId}`, childRunId: `${run.id}:${chunk.chunkId}` }) : { ok: false, envelope: null };
  const gravityMeta = {
    profileId: gravityDecision?.profileId || chunk.gravityProfile,
    provider: sRes?.provider || 'atax_remote',
    account: sRes?.account || sRes?.accountId || sRes?.metadata?.accountAlias || null,
    resourceId: sRes?.resourceId || sRes?.id || chunk.workerId,
    targetClass: 'remote_device',
    decisionId: gravityDecision?.decisionId || null,
  };
  const envelope = createExecutionEnvelope({
    dispatchId, workflowId: workflow.id, workflowRevision: run.workflowRevision ?? workflow.revision ?? 1,
    runId: run.id, nodeId: chunk.chunkId, executionKind: 'workflow_chunk',
    target: { class: 'remote_device', workerId: chunk.workerId }, attempt: 1, fenceToken: 1, timeoutMs: chunk.timeoutMs,
    inputs: { operation: 'workflow.chunk', chunkId: chunk.chunkId, workerId: chunk.workerId, nodeOrder: chunk.nodeOrder, nodes: chunk.nodes, edges: chunk.edges, workflowInputs: isObj(inputs) ? inputs : {} },
    nodeSpec: { kind: 'workflow_chunk', capabilityCategory: 'stock', capabilityId: 'atax-platform', endpointId: 'atax_workflow_chunk_execute', label: `Remote Chunk (${chunk.nodeOrder.length} nodes -> ${chunk.workerId})`, timeoutMs: chunk.timeoutMs },
    policy: { confirmationSatisfied: chunk.confirmationSatisfied, maxAttempts: chunk.maxAttempts, leaseSeconds: chunk.leaseSeconds },
    fmrl: childFmrl.ok ? childFmrl.envelope : null, gravity: gravityMeta, ownerSubject: principal.id, nowMs,
  });
  const envCheck = validateExecutionEnvelope(envelope, { parentFmrl: rootFmrl, ownerSubject: principal.id });
  if (!envCheck.valid) { const err = new Error(`Invalid chunk envelope "${chunk.chunkId}": ${envCheck.errors.join(' ')}`); err.code = 'INVALID_ENVELOPE'; throw err; }
  const dispatch = {
    dispatchId, workflowId: workflow.id, runId: run.id, nodeId: chunk.chunkId, ownerId: principal.id, attempt: 1,
    idempotencyKey: buildIdempotencyKey(run.id, chunk.chunkId, 1), logicalKey: buildLogicalIdempotencyKey(run.id, chunk.chunkId),
    targetClass: 'remote_device', targetWorkerId: chunk.workerId, status: 'pending', fencingToken: 1, envelope,
    fmrlCorrelationId: rootFmrl?.rootRunId || run.id, fmrlDepth: childFmrl.ok ? childFmrl.envelope.depth : 1,
    gravityProfileId: gravityMeta.profileId, selectedProvider: gravityMeta.provider, selectedAccount: gravityMeta.account, selectedResourceId: gravityMeta.resourceId,
    executionEvidence: [`coalesced_nodes:${chunk.nodeOrder.join(',')}`],
  };
  const outboxEvent = createOutboxEventRef({
    ownerId: principal.id, eventType: 'dispatch.ready', workflowId: workflow.id, runId: run.id, dispatchId, nodeId: chunk.chunkId,
    targetClass: 'remote_device', gravityProfileId: gravityMeta.profileId, correlationId: run.correlationId || run.id, idempotencyKey: `dispatch.ready:${dispatchId}`, nowMs,
  });
  return { dispatch, outboxEvent };
}

export async function tryExecuteFullRemoteChunk({
  workflow, inputs, confirmed, timeoutMs, idempotencyKey, correlationId, nowMs, context,
  awaitCompletion, db, principal, entityKind, decomposeWorkflowGraph, admitWorkflowRun, dispatchStore,
}) {
  const nodes = Array.isArray(workflow?.definition?.nodes) ? workflow.definition.nodes : [];
  if (nodes.length < 2) return null;
  const probeDecomp = decomposeWorkflowGraph({
    workflow, definitionSnapshot: workflow.definition, runId: 'probe',
    workflowRevision: workflow.revision ?? 1, inputs, completedOutputs: {}, existingDispatches: [], confirmed, nowMs,
  });
  const probe = coalesceRemoteWorkflowChunks({ definitionSnapshot: workflow.definition, decomposition: probeDecomp });
  if (probe.chunks.length !== 1 || probe.unchunkedReadyNodes.length !== 0 || probe.chunks[0].nodeOrder.length !== nodes.length) return null;
  const admitted = await admitWorkflowRun({
    db, principal, workflowId: workflow.id, inputs, confirmed, timeoutMs, idempotencyKey, correlationId, nowMs, context,
  });
  const chunkDispatch = Array.isArray(admitted.dispatches) ? admitted.dispatches[0] : null;
  if (!chunkDispatch?.dispatchId || awaitCompletion === false) return admitted;
  const pollStart = Date.now();
  const maxWaitMs = Math.min(Math.max(3000, Number(timeoutMs) || 20000), 20000);
  let latest = null;
  while (Date.now() - pollStart < maxWaitMs) {
    await new Promise((r) => setTimeout(r, 900));
    latest = await dispatchStore.getDispatch(db, { ownerId: principal.id, dispatchId: chunkDispatch.dispatchId });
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
    distributed: { executionMode: 'workflow_chunk', workerId: chunkDispatch.targetWorkerId, dispatchId: chunkDispatch.dispatchId, chunkId: chunkDispatch.nodeId, coalescedNodes: probe.chunks[0].nodeOrder, provider: chunkDispatch.selectedProvider || 'atax_remote' },
    checkpoints: [], failure: latest.status === 'failed' ? { message: latest.errorMessage || out.error || 'Remote workflow chunk failed.' } : null,
    startedAt: new Date(pollStart).toISOString(), completedAt: new Date().toISOString(), durationMs: Date.now() - pollStart,
  };
}
