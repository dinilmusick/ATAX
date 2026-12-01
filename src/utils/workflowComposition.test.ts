import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type {
  CapabilityRecord,
  CustomEdgeItem,
  WorkflowDefinition,
  WorkflowSubWorkflowNodeItem,
} from '../types/substrate.ts';
import {
  cascadeDeleteWorkflowSubNodes,
  deriveSubWorkflowPorts,
  getCallableWorkflowOptions,
  wouldCreateWorkflowCycle,
} from './workflowComposition.ts';

function mkWorkflow(id: string, name: string): WorkflowDefinition {
  const now = '2026-12-01T00:00:00.000Z';
  return {
    id,
    name,
    description: `${name} description`,
    status: 'active',
    createdAt: now,
    updatedAt: now,
  };
}

describe('workflowComposition utilities', () => {
  it('prevents direct and transitive cycles when calling sub-workflows', () => {
    const subNodes: WorkflowSubWorkflowNodeItem[] = [
      { id: 'sw-1', workflowId: 'wf-b', targetWorkflowId: 'wf-a', label: 'A', x: 0, y: 0 },
      { id: 'sw-2', workflowId: 'wf-c', targetWorkflowId: 'wf-b', label: 'B', x: 0, y: 0 },
    ];

    assert.equal(wouldCreateWorkflowCycle('wf-a', 'wf-a', subNodes), true);
    assert.equal(wouldCreateWorkflowCycle('wf-a', 'wf-b', subNodes), true);
    assert.equal(wouldCreateWorkflowCycle('wf-a', 'wf-c', subNodes), true);
    assert.equal(wouldCreateWorkflowCycle('wf-c', 'wf-a', subNodes), false);

    const allWorkflows = [
      mkWorkflow('wf-a', 'Alpha'),
      mkWorkflow('wf-b', 'Beta'),
      mkWorkflow('wf-c', 'Gamma'),
      mkWorkflow('wf-d', 'Delta'),
    ];
    const callableFromA = getCallableWorkflowOptions('wf-a', allWorkflows, subNodes);
    assert.deepEqual(
      callableFromA.map((w) => w.id),
      ['wf-d']
    );
  });

  it('derives default and aspect-enriched I/O ports for callable sub-workflows', () => {
    const ports = deriveSubWorkflowPorts({
      targetWorkflowId: 'wf-child',
      capNodes: [
        {
          id: 'cn-1',
          workflowId: 'wf-child',
          capabilityId: 'cap-1',
          capabilitySlug: 'deploy-cap',
          label: 'Deploy Cap',
          x: 0,
          y: 0,
        },
      ],
      aspectNodes: [
        {
          id: 'an-1',
          workflowId: 'wf-child',
          parentCapabilityNodeId: 'cn-1',
          capabilitySlug: 'deploy-cap',
          aspectKind: 'scripts',
          direction: 'output',
          title: 'Build Script',
          subtitle: 'Deploy Cap',
          selectedItems: [],
          inputs: ['branch'],
          outputs: ['artifact_url'],
          x: 0,
          y: 0,
        },
      ],
      subWorkflowNodes: [],
      capabilitiesBySlug: new Map<string, CapabilityRecord>(),
    });

    assert.equal(ports.capabilityCount, 1);
    assert.equal(ports.aspectCount, 1);
    assert.equal(ports.inputPorts[0].id, 'wf-in:input');
    assert.equal(ports.inputPorts[1].id, 'wf-in:branch');
    assert.equal(ports.outputPorts[0].id, 'wf-out:output');
    assert.equal(ports.outputPorts[1].id, 'wf-out:artifact_url');
  });

  it('cascades deletion of a workflow to sub-workflow caller nodes and edges', () => {
    const subNodes: WorkflowSubWorkflowNodeItem[] = [
      { id: 'sw-1', workflowId: 'wf-parent', targetWorkflowId: 'wf-deleted', label: 'Sub', x: 0, y: 0 },
      { id: 'sw-2', workflowId: 'wf-parent', targetWorkflowId: 'wf-keep', label: 'Keep', x: 0, y: 0 },
    ];
    const edges: CustomEdgeItem[] = [
      { id: 'e1', scopeKey: 'workflow:wf-parent', source: 'cap-1', target: 'sw-1', label: 'chain' },
      { id: 'e2', scopeKey: 'workflow:wf-parent', source: 'cap-1', target: 'sw-2', label: 'chain' },
      { id: 'e3', scopeKey: 'workflow:wf-deleted', source: 'x', target: 'y', label: 'chain' },
    ];
    const res = cascadeDeleteWorkflowSubNodes({
      deletedWorkflowId: 'wf-deleted',
      subWorkflowNodes: subNodes,
      customEdges: edges,
    });
    assert.deepEqual(
      res.subWorkflowNodes.map((n) => n.id),
      ['sw-2']
    );
    assert.deepEqual(
      res.customEdges.map((e) => e.id),
      ['e2']
    );
  });
});
