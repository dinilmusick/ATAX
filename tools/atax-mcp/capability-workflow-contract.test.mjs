import test from 'node:test';
import assert from 'node:assert/strict';
import {
  TEMPORARY_WORKFLOW_RETENTION_MS,
  createTemporaryWorkflowId,
  createTemporaryWorkflowRecord,
  createWorkflowCheckpointRecord,
  createWorkflowRunRecord,
  isCompactWorkflowId,
  isTemporaryWorkflowExpired,
} from '../../shared/capability-workflow-contract.mjs';

const fixedBody = () => 'Abcdef012345';

test('temporary workflow IDs are short, URL-safe, and carry sufficient random body length', () => {
  const id = createTemporaryWorkflowId(fixedBody);
  assert.equal(id, 'w_Abcdef012345');
  assert.equal(id.length, 14);
  assert.equal(isCompactWorkflowId(id), true);
  assert.equal(isCompactWorkflowId('workflow-123456789012'), false);
});

test('temporary workflow records are owner-bound and expire after exactly 24 hours', () => {
  const nowMs = Date.parse('2026-12-15T10:00:00.000Z');
  const record = createTemporaryWorkflowRecord({
    ownerId: 'principal-1',
    definition: { nodes: [], edges: [] },
    nowMs,
    idFactory: () => createTemporaryWorkflowId(fixedBody),
  });
  assert.equal(record.kind, 'temporary');
  assert.equal(record.ownerId, 'principal-1');
  assert.equal(Date.parse(record.expiresAt) - Date.parse(record.createdAt), TEMPORARY_WORKFLOW_RETENTION_MS);
  assert.equal(isTemporaryWorkflowExpired(record, nowMs + TEMPORARY_WORKFLOW_RETENTION_MS - 1), false);
  assert.equal(isTemporaryWorkflowExpired(record, nowMs + TEMPORARY_WORKFLOW_RETENTION_MS), true);
});

test('workflow runs are isolated by workflow ID, run ID, revision, and principal', () => {
  const workflow = { id: 'w_Abcdef012345', ownerId: 'principal-1', revision: 3 };
  const run = createWorkflowRunRecord({
    workflow,
    ownerId: 'principal-1',
    nowMs: Date.parse('2026-12-15T10:00:00.000Z'),
    idFactory: () => 'r_Abcdef012345',
  });
  assert.equal(run.workflowId, workflow.id);
  assert.equal(run.workflowRevision, 3);
  assert.equal(run.ownerId, 'principal-1');
  assert.equal(run.status, 'queued');
  assert.throws(() => createWorkflowRunRecord({ workflow, ownerId: 'principal-2' }), /authorization/i);
});

test('checkpoints identify one workflow run, node, and input/output boundary', () => {
  const checkpoint = createWorkflowCheckpointRecord({
    workflowId: 'w_Abcdef012345',
    runId: 'r_Abcdef012345',
    nodeId: 'node-2',
    phase: 'output',
    payload: { accepted: true },
    nowMs: Date.parse('2026-12-15T10:00:00.000Z'),
    idFactory: () => 'c_Abcdef012345',
  });
  assert.equal(checkpoint.workflowId, 'w_Abcdef012345');
  assert.equal(checkpoint.runId, 'r_Abcdef012345');
  assert.equal(checkpoint.nodeId, 'node-2');
  assert.equal(checkpoint.phase, 'output');
  assert.deepEqual(checkpoint.payload, { accepted: true });
  assert.throws(() => createWorkflowCheckpointRecord({
    workflowId: 'w_Abcdef012345',
    runId: 'r_Abcdef012345',
    nodeId: 'node-2',
    phase: 'both',
    payload: null,
  }), /input or output/);
});
