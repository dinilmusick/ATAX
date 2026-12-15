/**
 * Shared contracts for the unified ATAX Capability Workflow execution model.
 *
 * This module is intentionally runtime-agnostic (Cloudflare Workers + Node).
 * Persistence, authorization, and execution are supplied by the server adapters.
 */

export const TEMPORARY_WORKFLOW_RETENTION_MS = 24 * 60 * 60 * 1000;
export const WORKFLOW_ID_PREFIX = 'w_';
export const WORKFLOW_RUN_ID_PREFIX = 'r_';
export const WORKFLOW_CHECKPOINT_ID_PREFIX = 'c_';
const COMPACT_ID_BODY_LENGTH = 12;
const BASE64URL = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';

function randomCompactBody() {
  const cryptoApi = globalThis.crypto;
  if (!cryptoApi || typeof cryptoApi.getRandomValues !== 'function') {
    throw new Error('Secure randomness is required to generate workflow identifiers.');
  }
  const bytes = cryptoApi.getRandomValues(new Uint8Array(9));
  let output = '';
  for (let i = 0; i < bytes.length; i += 3) {
    const a = bytes[i];
    const b = bytes[i + 1];
    const c = bytes[i + 2];
    output += BASE64URL[a >> 2];
    output += BASE64URL[((a & 3) << 4) | (b >> 4)];
    output += BASE64URL[((b & 15) << 2) | (c >> 6)];
    output += BASE64URL[c & 63];
  }
  return output;
}

function compactId(prefix, bodyFactory = randomCompactBody) {
  const body = bodyFactory();
  if (typeof body !== 'string' || body.length !== COMPACT_ID_BODY_LENGTH || !/^[A-Za-z0-9_-]+$/.test(body)) {
    throw new Error('Compact workflow identifier body must be 12 URL-safe characters.');
  }
  return prefix + body;
}

export function createTemporaryWorkflowId(bodyFactory) {
  return compactId(WORKFLOW_ID_PREFIX, bodyFactory);
}

export function createWorkflowRunId(bodyFactory) {
  return compactId(WORKFLOW_RUN_ID_PREFIX, bodyFactory);
}

export function createWorkflowCheckpointId(bodyFactory) {
  return compactId(WORKFLOW_CHECKPOINT_ID_PREFIX, bodyFactory);
}

export function isCompactWorkflowId(value) {
  return typeof value === 'string' && /^w_[A-Za-z0-9_-]{12}$/.test(value);
}

export function isTemporaryWorkflowExpired(record, nowMs = Date.now()) {
  if (!record || record.kind !== 'temporary') return false;
  const expiresAtMs = Date.parse(record.expiresAt || '');
  return Number.isFinite(expiresAtMs) && expiresAtMs <= nowMs;
}

export function createTemporaryWorkflowRecord({
  ownerId,
  definition,
  nowMs = Date.now(),
  idFactory = createTemporaryWorkflowId,
}) {
  if (typeof ownerId !== 'string' || !ownerId.trim()) {
    throw new Error('A principal owner ID is required for a temporary workflow.');
  }
  if (!definition || typeof definition !== 'object' || Array.isArray(definition)) {
    throw new Error('A workflow definition object is required.');
  }
  const id = idFactory();
  const createdAt = new Date(nowMs).toISOString();
  return {
    id,
    kind: 'temporary',
    ownerId,
    definition,
    revision: 1,
    status: 'draft',
    createdAt,
    updatedAt: createdAt,
    expiresAt: new Date(nowMs + TEMPORARY_WORKFLOW_RETENTION_MS).toISOString(),
  };
}

export function createWorkflowRunRecord({
  workflow,
  ownerId,
  nowMs = Date.now(),
  idFactory = createWorkflowRunId,
}) {
  if (!workflow || typeof workflow.id !== 'string' || !workflow.id) {
    throw new Error('A workflow ID is required to create a run.');
  }
  if (typeof ownerId !== 'string' || !ownerId.trim()) {
    throw new Error('A principal owner ID is required to create a workflow run.');
  }
  if (workflow.ownerId && workflow.ownerId !== ownerId) {
    throw new Error('Workflow owner authorization failed.');
  }
  const startedAt = new Date(nowMs).toISOString();
  return {
    id: idFactory(),
    workflowId: workflow.id,
    workflowRevision: Number.isInteger(workflow.revision) ? workflow.revision : 1,
    ownerId,
    status: 'queued',
    startedAt,
    updatedAt: startedAt,
    completedAt: null,
  };
}

export function createWorkflowCheckpointRecord({
  workflowId,
  runId,
  nodeId,
  phase,
  payload,
  nowMs = Date.now(),
  idFactory = createWorkflowCheckpointId,
}) {
  if (!workflowId || !runId || !nodeId) {
    throw new Error('workflowId, runId, and nodeId are required for a checkpoint.');
  }
  if (phase !== 'input' && phase !== 'output') {
    throw new Error('Checkpoint phase must be input or output.');
  }
  return {
    id: idFactory(),
    workflowId,
    runId,
    nodeId,
    phase,
    payload,
    capturedAt: new Date(nowMs).toISOString(),
  };
}
