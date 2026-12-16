import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  WORKFLOW_KINDS,
  validateWorkflowDefinition,
} from '../../shared/capability-workflow-contract.mjs';
import {
  createGoalGraphCapabilityWorkflowNode,
  assertCapabilityWorkflowReference,
} from '../../shared/capability-workflow-identity-contract.mjs';
import { ATAX_EXCLUDED_MCP_TOOLS } from '../../shared/atax-module-registry.mjs';
import { visualTools } from './visual-tools.mjs';
import { createCapabilityWorkflowService } from './capability-workflow-service.mjs';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

test('negative test: parallel task workflow kind and legacy identity fields are permanently forbidden', async () => {
  assert.ok(!WORKFLOW_KINDS.includes('task'), 'WORKFLOW_KINDS must not include "task"');
  assert.deepEqual(WORKFLOW_KINDS, ['temporary', 'saved']);

  const badKind = validateWorkflowDefinition({
    kind: 'task',
    nodes: [{ id: 'n1', kind: 'script', code: 'return 1;' }],
    edges: [],
  });
  assert.equal(badKind.valid, false);

  const badFields = validateWorkflowDefinition({
    taskId: 'legacy-1',
    actions: ['Step 1'],
    nodes: [{ id: 'n1', kind: 'script', code: 'return 1;' }],
    edges: [],
  });
  assert.equal(badFields.valid, false);

  const service = createCapabilityWorkflowService();
  await assert.rejects(
    () => service.composeWorkflow({
      db: null,
      principal: { id: 'owner-1', scopes: ['atax:write'] },
      kind: 'task',
      definition: { nodes: [{ id: 'n1', kind: 'script', code: 'return 1;' }], edges: [] },
    }),
    /sole executable work entity|removed/i
  );
});

test('negative test: removed legacy Task UI, workspace, checklist, and runner files cannot exist', () => {
  const forbiddenFiles = [
    'src/components/TaskChecklistNode.tsx',
    'src/components/TaskWorkspace.tsx',
    'src/components/HumanTaskWorkspace.tsx',
    'src/utils/taskGraphInternals.ts',
    'src/utils/taskWorkflowRunner.ts',
    'src/utils/humanTaskWorkspace.ts',
    'server/taskWorkflowService.ts',
    'server/humanTaskWorkspace.ts',
  ];
  for (const rel of forbiddenFiles) {
    assert.equal(fs.existsSync(path.join(REPO_ROOT, rel)), false, `Forbidden legacy file must remain deleted: ${rel}`);
  }
});

test('negative test: legacy visual task step and parallel task execution MCP tools are removed and excluded', () => {
  const removedTools = [
    'atax_visual_task_step_create',
    'atax_visual_task_step_update',
    'atax_visual_task_step_delete',
    'atax_visual_task_workflow_execute',
  ];
  const activeNames = new Set(visualTools.map((t) => t.name));
  for (const name of removedTools) {
    assert.equal(activeNames.has(name), false, `Legacy tool "${name}" must not be registered`);
    assert.ok(ATAX_EXCLUDED_MCP_TOOLS.includes(name), `Legacy tool "${name}" must be in ATAX_EXCLUDED_MCP_TOOLS`);
  }
});

test('Goal graph composes multiple canonical Capability Workflow nodes with dependencies directly', () => {
  const nodeA = createGoalGraphCapabilityWorkflowNode({
    id: 'goal-node-a',
    workflowId: 'w_build0000001',
    revision: 1,
    label: 'Build & Test',
  });
  const nodeB = createGoalGraphCapabilityWorkflowNode({
    id: 'goal-node-b',
    workflowId: 'w_deploy000002',
    revision: 2,
    label: 'Deploy Release',
  });

  assert.equal(nodeA.type, 'capability_workflow');
  assert.equal(nodeB.type, 'capability_workflow');
  assertCapabilityWorkflowReference(nodeA.data);
  assertCapabilityWorkflowReference(nodeB.data);

  const goalGraph = {
    goalId: 'goal-v2-release',
    nodes: [nodeA, nodeB],
    edges: [{ id: 'dep-a-b', source: nodeA.id, target: nodeB.id, kind: 'depends_on' }],
  };
  assert.equal(goalGraph.nodes.length, 2);
  assert.equal(goalGraph.edges[0].source, 'goal-node-a');
  assert.equal(goalGraph.edges[0].target, 'goal-node-b');
});
