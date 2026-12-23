import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import type {
  CapabilityRecord,
  WorkflowDefinition,
  WorkflowSubWorkflowNodeItem,
} from '../types/substrate';
import {
  ATAX_FRONTEND_MODULES,
  getAtaxModuleForTab,
  normalizeWorkflowTerminology,
  resolveModuleTabParam,
} from './ataxModuleTaxonomy';
import { discoverWorkflowModuleCatalog } from './workflowModuleCatalog';
import {
  getWorkflowHierarchyTrail,
  instantiateWorkflowForGoal,
  isGoalWorkflowInstance,
  isReusableWorkflow,
  markGoalInstanceModified,
  promoteGoalInstanceToNewReusableWorkflow,
  saveGoalInstanceBackToPreset,
  type WorkflowGraphSnapshot,
} from './workflowInstanceModel';
import {
  detectGraphEdgeCycles,
  evaluateWorkflowGraphValidation,
  findSubWorkflowCyclePath,
  validateWorkflowEdgePortCompatibility,
} from './workflowValidationUx';

function makeCap(overrides: Partial<CapabilityRecord> = {}): CapabilityRecord {
  return {
    id: overrides.id ?? 'cap-1',
    slug: overrides.slug ?? 'github-ops',
    name: overrides.name ?? 'GitHub Operations',
    description: overrides.description ?? 'Repository and PR operations',
    category: overrides.category ?? 'stock',
    status: overrides.status ?? 'active',
    endpoints: overrides.endpoints ?? [
      { id: 'ep-1', name: 'List PRs', method: 'GET', urlTemplate: '/repos/{owner}/{repo}/pulls' },
    ],
    scripts: overrides.scripts ?? [],
    mcpServers: overrides.mcpServers ?? [],
    repos: overrides.repos ?? [],
    skills: overrides.skills ?? [],
    createdAt: '2026-12-18T00:00:00.000Z',
    updatedAt: '2026-12-18T00:00:00.000Z',
  } as unknown as CapabilityRecord;
}

function makeWorkflow(overrides: Partial<WorkflowDefinition> = {}): WorkflowDefinition {
  return {
    id: overrides.id ?? 'wf-release',
    name: overrides.name ?? 'Release Pipeline',
    description: overrides.description ?? 'Build, test, and deploy release artifacts',
    kind: overrides.kind ?? 'saved',
    scope: overrides.scope ?? 'reusable',
    ownerModule: overrides.ownerModule ?? 'techne',
    revision: overrides.revision ?? 2,
    status: overrides.status ?? 'active',
    createdAt: '2026-12-18T00:00:00.000Z',
    updatedAt: '2026-12-18T00:00:00.000Z',
    ...overrides,
  };
}

function emptySnapshot(): WorkflowGraphSnapshot {
  return {
    capNodes: [],
    aspectNodes: [],
    subWorkflowNodes: [],
    hydraNodes: [],
    fernaNodes: [],
    terraNodes: [],
    brainNodes: [],
    branchingNodes: [],
    stickyNotes: [],
    groupBoxes: [],
    customEdges: [],
  };
}

test('ATAX 3.0 frontend taxonomy organizes navigation around Techne, Neura, Hydra, Terra, Ferna, and Agora', () => {
  const ids = ATAX_FRONTEND_MODULES.map((m) => m.id);
  assert.deepEqual(ids, ['techne', 'neura', 'hydra', 'terra', 'ferna', 'agora']);

  assert.equal(getAtaxModuleForTab('workflows')?.id, 'techne');
  assert.equal(getAtaxModuleForTab('skills')?.id, 'techne');
  assert.equal(getAtaxModuleForTab('brains')?.id, 'neura');
  assert.equal(getAtaxModuleForTab('intelligence')?.id, 'neura');
  assert.equal(getAtaxModuleForTab('hydra')?.id, 'hydra');
  assert.equal(getAtaxModuleForTab('terra')?.id, 'terra');
  assert.equal(getAtaxModuleForTab('deployments')?.id, 'terra');
  assert.equal(getAtaxModuleForTab('ferna')?.id, 'ferna');
  assert.equal(getAtaxModuleForTab('messages')?.id, 'agora');
  assert.equal(getAtaxModuleForTab('settings'), null);

  // Module & legacy URL deep links
  assert.equal(resolveModuleTabParam('techne'), 'workflows');
  assert.equal(resolveModuleTabParam('neura'), 'brains');
  assert.equal(resolveModuleTabParam('agora'), 'messages');
  assert.equal(resolveModuleTabParam('visions'), 'brains');
  assert.equal(resolveModuleTabParam('worksockets'), 'ferna');
  assert.equal(resolveModuleTabParam('workflows'), 'workflows');

  assert.equal(
    normalizeWorkflowTerminology('Edit Capability Workflow in Capability Workflows'),
    'Edit Workflow in Workflows'
  );
});

test('Frontend src/ contains zero legacy user-facing "Capability Workflow" labels', () => {
  const srcRoot = path.resolve(process.cwd(), 'src');
  const violations: string[] = [];
  const walk = (dir: string) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(full);
      } else if (
        /\.(ts|tsx)$/.test(entry.name) &&
        !entry.name.endsWith('.test.ts') &&
        entry.name !== 'ataxModuleTaxonomy.ts'
      ) {
        const text = fs.readFileSync(full, 'utf8');
        if (/capability workflow/i.test(text)) {
          violations.push(path.relative(srcRoot, full));
        }
      }
    }
  };
  walk(srcRoot);
  assert.deepEqual(violations, []);
});

test('discoverWorkflowModuleCatalog exposes actual registered operations across all 6 modules without inventing unregistered nodes', () => {
  const wfA = makeWorkflow({ id: 'wf-a', name: 'Pipeline A' });
  const wfB = makeWorkflow({ id: 'wf-b', name: 'Helper B' });
  const wfC = makeWorkflow({ id: 'wf-c', name: 'Cyclic C' });
  // wf-c already calls wf-a, so wf-a calling wf-c would form a cycle
  const subNodes: WorkflowSubWorkflowNodeItem[] = [
    { id: 'sw-1', workflowId: 'wf-c', targetWorkflowId: 'wf-a', label: 'Pipeline A', x: 0, y: 0 },
  ];

  const categories = discoverWorkflowModuleCatalog({
    capabilities: [makeCap({ slug: 'github-ops', name: 'GitHub Ops' })],
    workflows: [wfA, wfB, wfC],
    currentWorkflowId: 'wf-a',
    allSubWorkflowNodes: subNodes,
  });

  assert.deepEqual(
    categories.map((c) => c.moduleId),
    ['techne', 'neura', 'hydra', 'ferna', 'terra', 'agora']
  );

  const techne = categories.find((c) => c.moduleId === 'techne')!;
  assert.ok(techne.operations.some((o) => o.nodeKind === 'capability_endpoint' && o.capabilitySlug === 'github-ops'));
  assert.ok(techne.operations.some((o) => o.nodeKind === 'sub_workflow' && o.targetWorkflowId === 'wf-b'));
  assert.ok(!techne.operations.some((o) => o.targetWorkflowId === 'wf-c'), 'Cyclic workflow must be excluded');
  assert.equal(techne.excludedCyclicWorkflows?.length, 1);
  assert.equal(techne.excludedCyclicWorkflows?.[0].workflowId, 'wf-c');

  const neura = categories.find((c) => c.moduleId === 'neura')!;
  assert.deepEqual(
    neura.operations.map((o) => o.operation),
    ['get_context', 'viewport', 'search_memory', 'store_memory']
  );
  assert.ok(neura.pendingBackendNotice?.includes('Intelligence Spec'));

  const hydra = categories.find((c) => c.moduleId === 'hydra')!;
  assert.ok(hydra.operations.some((o) => o.operation === 'write'));
  assert.ok(hydra.operations.some((o) => o.operation === 'delete' && o.requiresConfirmation));

  const ferna = categories.find((c) => c.moduleId === 'ferna')!;
  assert.ok(ferna.operations.some((o) => o.operation === 'build'));
  assert.ok(ferna.operations.some((o) => o.operation === 'exec_script' && o.requiresConfirmation));

  const terra = categories.find((c) => c.moduleId === 'terra')!;
  assert.ok(terra.operations.some((o) => o.operation === 'deploy' && o.requiresConfirmation));
  assert.ok(terra.operations.some((o) => o.operation === 'health_check' && !o.requiresConfirmation));

  // Agora has 0 fabricated operations when none are registered on backend
  const agora = categories.find((c) => c.moduleId === 'agora')!;
  assert.equal(agora.operations.length, 0);
  assert.ok(agora.pendingBackendNotice?.includes('No Agora workflow operations'));

  // When a live Agora capability or backend registry op IS present, Agora discovers it dynamically
  const withAgora = discoverWorkflowModuleCatalog({
    capabilities: [makeCap({ slug: 'agora-notify', name: 'Agora Channel Notify', description: 'Send Agora messaging update' })],
    workflows: [wfA],
    currentWorkflowId: 'wf-a',
    allSubWorkflowNodes: [],
  });
  const agoraLive = withAgora.find((c) => c.moduleId === 'agora')!;
  assert.equal(agoraLive.operations.length, 1);
  assert.equal(agoraLive.operations[0].capabilitySlug, 'agora-notify');
  assert.equal(agoraLive.pendingBackendNotice, null);
});

test('Goal Workflow instantiation preserves hierarchy, source provenance, independent editing, and explicit save-back', () => {
  const sourcePreset = makeWorkflow({
    id: 'wf-preset-1',
    name: 'Deploy Service',
    revision: 3,
    scope: 'reusable',
  });
  const sourceSnap: WorkflowGraphSnapshot = {
    ...emptySnapshot(),
    hydraNodes: [
      { id: 'h1', label: 'Pull Repo', operation: 'read', shardCategory: 'git', x: 100, y: 100 },
    ],
    terraNodes: [
      { id: 't1', label: 'Deploy Prod', operation: 'deploy', burrowName: 'prod-app', x: 420, y: 100 },
    ],
    customEdges: [
      {
        id: 'e1',
        scopeKey: 'workflow:wf-preset-1',
        source: 'h1',
        target: 't1',
        sourceHandle: 'out:hydra_asset',
        targetHandle: 'in:deployable',
        label: 'repo',
      },
    ],
  };

  assert.equal(isReusableWorkflow(sourcePreset), true);
  assert.equal(isGoalWorkflowInstance(sourcePreset), false);

  // Instantiate for a Goal
  const { instanceWorkflow, instanceSnapshot } = instantiateWorkflowForGoal({
    sourceWorkflow: sourcePreset,
    goalId: 'goal-q4-launch',
    goalTitle: 'Q4 Launch',
    sourceSnapshot: sourceSnap,
    idSuffix: 'test1',
  });

  assert.equal(isGoalWorkflowInstance(instanceWorkflow), true);
  assert.equal(instanceWorkflow.goalId, 'goal-q4-launch');
  assert.equal(instanceWorkflow.provenance?.sourceWorkflowId, 'wf-preset-1');
  assert.equal(instanceWorkflow.provenance?.sourceWorkflowName, 'Deploy Service');
  assert.equal(instanceWorkflow.provenance?.sourceWorkflowRevision, 3);
  assert.equal(instanceWorkflow.provenance?.locallyModified, false);

  // Hierarchy trail matches Goal -> Workflow Node -> Workflow Node Graph -> Graph Nodes
  const trail = getWorkflowHierarchyTrail(instanceWorkflow, 2);
  assert.deepEqual(
    trail.map((s) => s.detail),
    ['Goal', 'Workflow Node', 'Workflow Node Graph', 'Graph Nodes']
  );

  // Cloned node/edge IDs are isolated from source preset
  assert.notEqual(instanceSnapshot.hydraNodes[0].id, 'h1');
  assert.notEqual(instanceSnapshot.terraNodes[0].id, 't1');
  assert.equal(instanceSnapshot.customEdges[0].source, instanceSnapshot.hydraNodes[0].id);
  assert.equal(instanceSnapshot.customEdges[0].target, instanceSnapshot.terraNodes[0].id);

  // Independent editing does NOT mutate source preset
  instanceSnapshot.terraNodes[0].burrowName = 'staging-app';
  const modifiedInstance = markGoalInstanceModified(instanceWorkflow);
  assert.equal(modifiedInstance.provenance?.locallyModified, true);
  assert.equal(modifiedInstance.revision, 2);
  assert.equal(sourcePreset.revision, 3);
  assert.equal(sourceSnap.terraNodes[0].burrowName, 'prod-app');

  // Explicit save-back updates source preset revision and clears locallyModified
  const savedBack = saveGoalInstanceBackToPreset({
    instanceWorkflow: modifiedInstance,
    sourceWorkflow: sourcePreset,
    instanceSnapshot,
    idSuffix: 'sb1',
  });
  assert.equal(savedBack.updatedSourceWorkflow.revision, 4);
  assert.equal(savedBack.updatedSourceSnapshot.terraNodes[0].burrowName, 'staging-app');
  assert.equal(savedBack.updatedInstanceWorkflow.provenance?.sourceWorkflowRevision, 4);
  assert.equal(savedBack.updatedInstanceWorkflow.provenance?.locallyModified, false);

  // Explicit promote creates a new reusable workflow without mutating original source
  const promoted = promoteGoalInstanceToNewReusableWorkflow({
    instanceWorkflow: modifiedInstance,
    newName: 'Deploy Staging Service',
    instanceSnapshot,
    idSuffix: 'prom1',
  });
  assert.equal(isReusableWorkflow(promoted.newReusableWorkflow), true);
  assert.notEqual(promoted.newReusableWorkflow.id, sourcePreset.id);
  assert.equal(promoted.newReusableWorkflow.provenance, null);
});

test('Workflow validation UX detects transitive cycles, typed port mismatches, and confirmation/permission gates', () => {
  const workflows = [
    makeWorkflow({ id: 'wf-1', name: 'Alpha' }),
    makeWorkflow({ id: 'wf-2', name: 'Beta' }),
    makeWorkflow({ id: 'wf-3', name: 'Gamma' }),
  ];
  const subNodes: WorkflowSubWorkflowNodeItem[] = [
    { id: 'sw-1', workflowId: 'wf-2', targetWorkflowId: 'wf-3', label: 'Gamma', x: 0, y: 0 },
    { id: 'sw-2', workflowId: 'wf-3', targetWorkflowId: 'wf-1', label: 'Alpha', x: 0, y: 0 },
  ];
  const wfMap = new Map(workflows.map((w) => [w.id, w]));

  const cyclePath = findSubWorkflowCyclePath('wf-1', 'wf-2', subNodes, wfMap);
  assert.deepEqual(cyclePath, ['Alpha', 'Beta', 'Gamma', 'Alpha']);

  // Intra-graph edge cycle detection
  const edgeCycles = detectGraphEdgeCycles(
    ['n1', 'n2'],
    [
      { id: 'e1', source: 'n1', target: 'n2' },
      { id: 'e2', source: 'n2', target: 'n1' },
    ]
  );
  assert.equal(edgeCycles.length, 1);

  // Typed port compatibility: Hydra media -> Terra Burrow blocked
  const mediaPortCheck = validateWorkflowEdgePortCompatibility({
    sourceNode: { id: 'h-media', kind: 'hydra_drive', label: 'Hydra Media', assetKind: 'media', tags: ['media'] },
    targetNode: { id: 't-prod', kind: 'terra_burrow', label: 'Terra Burrow' },
  });
  assert.equal(mediaPortCheck.compatible, false);
  assert.equal(mediaPortCheck.code, 'port_incompatible');

  // Typed handle mismatch: out:context -> in:deployable blocked
  const handleMismatch = validateWorkflowEdgePortCompatibility({
    sourceNode: { id: 'b1', kind: 'brain_context', label: 'Brain Context' },
    targetNode: { id: 't1', kind: 'terra_burrow', label: 'Terra Burrow' },
    sourceHandle: 'out:context',
    targetHandle: 'in:deployable',
  });
  assert.equal(handleMismatch.compatible, false);

  // Full evaluation: blocked_validation when port error exists
  const blocked = evaluateWorkflowGraphValidation({
    workflowId: 'wf-1',
    nodes: [
      { id: 'h-media', kind: 'hydra_drive', moduleId: 'hydra', operation: 'read', label: 'Hydra Media', assetKind: 'media' },
      { id: 't-prod', kind: 'terra_burrow', moduleId: 'terra', operation: 'deploy', label: 'Terra Prod' },
    ],
    edges: [{ id: 'e1', source: 'h-media', target: 't-prod' }],
    allSubWorkflowNodes: [],
    allWorkflows: workflows,
  });
  assert.equal(blocked.valid, false);
  assert.equal(blocked.readinessState, 'blocked_validation');
  assert.ok(blocked.errors.some((e) => e.code === 'port_incompatible'));

  // Full evaluation: confirmation_required for valid graph with destructive/side-effect op
  const confirmReq = evaluateWorkflowGraphValidation({
    workflowId: 'wf-1',
    nodes: [
      { id: 'f1', kind: 'ferna_furnace', moduleId: 'ferna', operation: 'build', label: 'Build App' },
      { id: 't1', kind: 'terra_burrow', moduleId: 'terra', operation: 'deploy', label: 'Deploy App' },
    ],
    edges: [{ id: 'e1', source: 'f1', target: 't1', sourceHandle: 'out:artifact', targetHandle: 'in:deployable' }],
    allSubWorkflowNodes: [],
    allWorkflows: workflows,
  });
  assert.equal(confirmReq.valid, true);
  assert.equal(confirmReq.readinessState, 'confirmation_required');
  assert.equal(confirmReq.confirmationItems.length, 1);
  assert.equal(confirmReq.confirmationItems[0].nodeId, 't1');
  assert.ok(confirmReq.permissionScopes.includes('write'));

  // Full evaluation: ready for valid read-only graph
  const ready = evaluateWorkflowGraphValidation({
    workflowId: 'wf-1',
    nodes: [
      { id: 'b1', kind: 'brain_context', moduleId: 'neura', operation: 'get_context', label: 'Read Context' },
    ],
    edges: [],
    allSubWorkflowNodes: [],
    allWorkflows: workflows,
  });
  assert.equal(ready.valid, true);
  assert.equal(ready.readinessState, 'ready');
  assert.deepEqual(ready.permissionScopes, ['read']);
});

test('discoverWorkflowModuleCatalog dynamically exposes remote workers, OS, availability, capabilities, local workflows, and I/O schemas', () => {
  const categories = discoverWorkflowModuleCatalog({
    capabilities: [],
    workflows: [],
    currentWorkflowId: 'wf-root',
    allSubWorkflowNodes: [],
    remoteWorkers: [
      {
        workerId: 'mac-mini-01',
        os: 'macos',
        availability: 'available',
        online: true,
        automationDriver: { engine: 'appium', driver: 'mac2', ready: true, installed: true, maturity: 'ga_official' },
        capabilities: [{ id: 'local.automation.inspect_ui', name: 'Inspect UI', enabled: true, healthy: true }],
        localWorkflows: [
          {
            id: 'lwf_1',
            name: 'create_note',
            description: 'Create and verify note',
            sourceType: 'local',
            revision: 2,
            inputSchema: { type: 'object', properties: { title: { type: 'string' }, body: { type: 'string' } } },
            outputSchema: { type: 'object', properties: { verified: { type: 'boolean' } } },
          },
        ],
      },
    ],
  });
  const techne = categories.find((c) => c.moduleId === 'techne')!;
  const workerNode = techne.operations.find((o) => o.id === 'remote:mac-mini-01');
  assert.ok(workerNode);
  assert.equal(workerNode.nodeKind, 'remote_workflow');
  assert.equal(workerNode.remoteOs, 'macos');
  assert.equal(workerNode.remoteAvailability, 'available');
  assert.deepEqual(workerNode.remoteCapabilities, ['local.automation.inspect_ui']);

  const wfNode = techne.operations.find((o) => o.id === 'remote_wf:mac-mini-01:create_note');
  assert.ok(wfNode);
  assert.equal(wfNode.nodeKind, 'remote_workflow');
  assert.equal(wfNode.operation, 'execute_workflow');
  assert.deepEqual(wfNode.inputPorts, ['title', 'body']);
  assert.deepEqual(wfNode.outputPorts, ['verified']);
});
