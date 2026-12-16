import test from 'node:test';
import assert from 'node:assert/strict';
import {
  migrateLegacyRecordsToCapabilityWorkflows,
  certifyMigration,
} from '../../shared/capability-workflow-migration.mjs';
import { assertCapabilityWorkflowReference } from '../../shared/capability-workflow-identity-contract.mjs';

test('migrates legacy records, numbered actions, sticky notes, annotations, dependencies, evidence, and history idempotently', () => {
  const input = {
    existingWorkflows: [
      {
        id: 'w_existing0001',
        kind: 'saved',
        name: 'Existing Canonical Workflow',
        definition: { nodes: [{ id: 'n1', kind: 'script', code: 'return 1;' }], edges: [] },
      },
    ],
    legacyRecords: [
      {
        id: 'legacy-rec-1',
        title: 'Build Release Package',
        goalId: 'goal-release-v2',
        actions: [
          { id: 'act1', title: 'Compile', capabilityId: 'stock-platform', endpointId: 'atax_ci_run' },
          { id: 'act2', title: 'Verify checksum', completed: true },
        ],
      },
      {
        id: 'legacy-rec-2',
        title: 'Publish Release Notes',
        goalId: 'goal-release-v2',
        actions: ['Draft changelog', 'Publish'],
      },
      { title: 'Orphan Corrupt Record' },
    ],
    stickyNotes: [
      { id: 'sn-1', taskId: 'legacy-rec-1', text: 'Must sign macOS binary' },
      { id: 'sn-2', workflowId: 'w_existing0001', text: 'Keep idempotent' },
    ],
    annotations: [{ id: 'ann-1', taskId: 'legacy-rec-2', label: 'Release group' }],
    dependencies: [{ taskId: 'legacy-rec-2', dependsOnTaskId: 'legacy-rec-1' }],
    evidence: [{ id: 'ev-1', taskId: 'legacy-rec-1', summary: 'Build green SHA 1234' }],
    history: [{ id: 'hist-1', taskId: 'legacy-rec-1', status: 'completed' }],
    nowIso: '2026-12-16T12:00:00.000Z',
  };

  const pass1 = migrateLegacyRecordsToCapabilityWorkflows(input);
  const cert1 = certifyMigration(input, pass1);
  assert.equal(cert1.certified, true, cert1.errors.join('; '));
  assert.equal(pass1.workflows.length, 3);
  assert.equal(pass1.unmappable.length, 1);
  assert.equal(pass1.goalWorkflowNodes.length, 2);
  assert.ok(pass1.workflows.some((w) => w.id === 'w_existing0001'));

  for (const gwn of pass1.goalWorkflowNodes) {
    assert.equal(gwn.node.type, 'capability_workflow');
    assertCapabilityWorkflowReference(gwn.reference);
  }

  const wf1Id = pass1.idMap['legacy-rec-1'];
  const wf2Id = pass1.idMap['legacy-rec-2'];
  const wf1 = pass1.workflows.find((w) => w.id === wf1Id);
  const wf2 = pass1.workflows.find((w) => w.id === wf2Id);
  assert.equal(wf1.stickyNotes.length, 1);
  assert.equal(wf1.stickyNotes[0].text, 'Must sign macOS binary');
  assert.equal(wf1.evidence.length, 1);
  assert.equal(wf1.history.length, 1);
  assert.equal(wf2.annotations.length, 1);
  assert.deepEqual(wf2.dependencies, [wf1Id]);

  const pass2 = migrateLegacyRecordsToCapabilityWorkflows({
    ...input,
    existingWorkflows: pass1.workflows,
    stickyNotes: pass1.stickyNotes,
    annotations: pass1.annotations,
    evidence: pass1.evidence,
    history: pass1.history,
  });
  assert.equal(pass2.workflows.length, pass1.workflows.length);
  assert.deepEqual(pass2.workflows.map((w) => w.id).sort(), pass1.workflows.map((w) => w.id).sort());
  const wf1Pass2 = pass2.workflows.find((w) => w.id === wf1Id);
  assert.equal(wf1Pass2.stickyNotes.length, 1);
});
