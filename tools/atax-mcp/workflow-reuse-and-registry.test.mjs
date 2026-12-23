import test from 'node:test';
import assert from 'node:assert/strict';

import {
  computeWorkflowGraphSignature,
  extractWorkflowDependencies,
  findEquivalentWorkflowMatches,
  applyWorkflowDeprecation,
} from '../../shared/capability-workflow-contract.mjs';
import {
  createCapabilityWorkflowService,
  createWorkflowPersistenceStore,
} from './capability-workflow-service.mjs';
import { createSingleWorkflowTool } from './workflow-entrypoint.mjs';

const PRINCIPAL = { id: 'user-reuse-test', scopes: ['atax:read', 'atax:write'] };

function makeMockTools() {
  return [
    {
      name: 'mock_discover_app',
      description: 'Discover an installed application',
      scope: 'atax:read',
      sideEffect: 'read',
      inputSchema: { type: 'object', properties: { appName: { type: 'string' } }, required: ['appName'] },
      async invoke(args) {
        return { appId: `app_${args.appName}`, name: args.appName, found: true };
      },
    },
    {
      name: 'mock_launch_app',
      description: 'Launch an application',
      scope: 'atax:write',
      sideEffect: 'write',
      inputSchema: { type: 'object', properties: { appId: { type: 'string' } }, required: ['appId'] },
      async invoke(args) {
        return { launched: true, appId: args.appId };
      },
    },
    {
      name: 'mock_create_doc',
      description: 'Create and save a document',
      scope: 'atax:write',
      sideEffect: 'write',
      inputSchema: { type: 'object', properties: { title: { type: 'string' }, fail: { type: 'boolean' } }, required: ['title'] },
      async invoke(args) {
        if (args.fail) throw new Error('Simulated document save failure');
        return { docId: `doc_${args.title}`, saved: true };
      },
    },
    {
      name: 'mock_verify_result',
      description: 'Verify final automation result',
      scope: 'atax:read',
      sideEffect: 'read',
      inputSchema: { type: 'object', properties: { appId: { type: 'string' }, docId: { type: 'string' } } },
      async invoke(args) {
        return { verified: true, appId: args.appId, docId: args.docId };
      },
    },
  ];
}

function makeService(store = createWorkflowPersistenceStore()) {
  const tools = makeMockTools();
  const service = createCapabilityWorkflowService({
    store,
    getTools: () => tools,
    canUseScope: () => true,
    invokeTool: async (tool, args, db, principal) => (typeof tool === 'object' ? tool.invoke(args, db, principal) : makeMockTools().find((t) => t.name === tool).invoke(args, db, principal)),
  });
  return { service, store, tools };
}

test('Persistent workflow registry: discover, search, reuse without duplicate creation, and deprecation', async () => {
  const { service } = makeService();

  const wfADef = {
    name: 'Discover and Launch App',
    description: 'Reusable workflow to discover then launch an application',
    tags: ['desktop', 'launch'],
    nodes: [
      { id: 'd', kind: 'capability_endpoint', capabilityCategory: 'stock', capabilityId: 'atax-platform', endpointId: 'mock_discover_app', input: { appName: 'Writer' } },
      { id: 'l', kind: 'capability_endpoint', capabilityCategory: 'stock', capabilityId: 'atax-platform', endpointId: 'mock_launch_app', input: {} },
    ],
    edges: [{ source: 'd', target: 'l', sourcePath: 'appId', targetField: 'appId' }],
    outputNodeId: 'l',
  };

  // Compose temporary then save as reusable
  const temp = await service.composeWorkflow({ db: null, principal: PRINCIPAL, definition: wfADef, kind: 'temporary' });
  assert.equal(temp.kind, 'temporary');
  const saved = await service.saveWorkflow({ db: null, principal: PRINCIPAL, workflowId: temp.workflowId, slug: 'discover-launch-app', tags: ['desktop', 'launch'] });
  assert.equal(saved.kind, 'saved');
  assert.ok(saved.graphSignature.startsWith('wf_sig_'));
  assert.ok(saved.dependencies.includes('capability:atax-platform/mock_discover_app'));

  // 1. Discovery surfaces reusableWorkflows + reusePolicy
  const discovered = await service.discoverCapabilities({ db: null, principal: PRINCIPAL, query: 'launch' });
  assert.equal(discovered.reusePolicy.checkBeforeCreate, true);
  assert.ok(discovered.reusableWorkflows.some((w) => w.id === saved.workflowId));

  // Search registry excludes temporary executions
  const searchRes = await service.searchReusableWorkflows({ db: null, principal: PRINCIPAL, query: 'launch' });
  assert.equal(searchRes.count, 1);
  assert.equal(searchRes.workflows[0].id, saved.workflowId);

  // 2. Reuse prevents recreating equivalent workflow (different labels/ids, same structure)
  const equivalentDef = {
    name: 'Duplicate Launch Attempt',
    nodes: [
      { id: 'step_1', kind: 'capability_endpoint', capabilityCategory: 'stock', capabilityId: 'atax-platform', endpointId: 'mock_discover_app', input: { appName: 'Writer' } },
      { id: 'step_2', kind: 'capability_endpoint', capabilityCategory: 'stock', capabilityId: 'atax-platform', endpointId: 'mock_launch_app', input: {} },
    ],
    edges: [{ source: 'step_1', target: 'step_2', sourcePath: 'appId', targetField: 'appId' }],
    outputNodeId: 'step_2',
  };
  assert.equal(computeWorkflowGraphSignature(wfADef), computeWorkflowGraphSignature(equivalentDef));

  const reused = await service.composeWorkflow({
    db: null,
    principal: PRINCIPAL,
    definition: equivalentDef,
    kind: 'temporary',
    preventDuplicate: true,
  });
  assert.equal(reused.reusedExisting, true);
  assert.equal(reused.created, false);
  assert.equal(reused.workflowId, saved.workflowId);

  // Deprecation preserves record in history but hides from default search
  const dep = await service.deprecateWorkflow({
    db: null,
    principal: PRINCIPAL,
    workflowId: saved.workflowId,
    reason: 'Superseded by v2',
  });
  assert.equal(dep.status, 'deprecated');
  assert.ok(dep.revision >= 2);
  const afterDepSearch = await service.searchReusableWorkflows({ db: null, principal: PRINCIPAL, query: 'launch' });
  assert.equal(afterDepSearch.count, 0);
  const hist = await service.listWorkflowHistory({ db: null, principal: PRINCIPAL, includeDeprecated: true });
  assert.ok(hist.counts.deprecated >= 1);
});

test('Nested workflow composition (A -> B -> Verify), I/O mapping, provenance, and failure propagation', async () => {
  const { service } = makeService();

  const wfA = await service.composeWorkflow({
    db: null,
    principal: PRINCIPAL,
    kind: 'saved',
    name: 'Workflow A (Launch)',
    definition: {
      nodes: [
        { id: 'd', kind: 'capability_endpoint', capabilityCategory: 'stock', capabilityId: 'atax-platform', endpointId: 'mock_discover_app', input: { appName: 'Docs' } },
        { id: 'l', kind: 'capability_endpoint', capabilityCategory: 'stock', capabilityId: 'atax-platform', endpointId: 'mock_launch_app', input: {} },
      ],
      edges: [{ source: 'd', target: 'l', sourcePath: 'appId', targetField: 'appId' }],
      outputNodeId: 'l',
    },
  });

  const wfB = await service.composeWorkflow({
    db: null,
    principal: PRINCIPAL,
    kind: 'saved',
    name: 'Workflow B (Create Doc)',
    definition: {
      nodes: [
        { id: 'c', kind: 'capability_endpoint', capabilityCategory: 'stock', capabilityId: 'atax-platform', endpointId: 'mock_create_doc', input: { title: 'Notes' } },
      ],
      edges: [],
      outputNodeId: 'c',
    },
  });

  // 3 & 4. Compose C invoking A and B as sub_workflow nodes (no duplicated internal graphs)
  const wfC = await service.composeWorkflow({
    db: null,
    principal: PRINCIPAL,
    kind: 'saved',
    name: 'Workflow C (Composite)',
    definition: {
      nodes: [
        { id: 'run_a', kind: 'sub_workflow', workflowId: wfA.workflowId, input: {} },
        { id: 'run_b', kind: 'sub_workflow', workflowId: wfB.workflowId, input: {} },
        { id: 'verify', kind: 'capability_endpoint', capabilityCategory: 'stock', capabilityId: 'atax-platform', endpointId: 'mock_verify_result', input: {} },
      ],
      edges: [
        { source: 'run_a', target: 'verify', sourcePath: 'appId', targetField: 'appId' },
        { source: 'run_b', target: 'verify', sourcePath: 'docId', targetField: 'docId' },
      ],
      outputNodeId: 'verify',
    },
  });

  assert.ok(wfC.dependencies.includes(`workflow:${wfA.workflowId}`));
  assert.ok(wfC.dependencies.includes(`workflow:${wfB.workflowId}`));

  // Execute C and verify nested provenance
  const receipt = await service.executeWorkflow({ db: null, principal: PRINCIPAL, workflowId: wfC.workflowId });
  assert.equal(receipt.status, 'completed');
  assert.ok(Array.isArray(receipt.nestedRuns));
  assert.equal(receipt.nestedRuns.length, 2);
  assert.equal(receipt.callProvenance.calleeWorkflowId, wfC.workflowId);

  // History filter by dependencyWorkflowId finds C
  const dependents = await service.searchReusableWorkflows({
    db: null,
    principal: PRINCIPAL,
    dependencyWorkflowId: wfA.workflowId,
  });
  assert.ok(dependents.workflows.some((w) => w.id === wfC.workflowId));

  // 9. Failure propagation from nested workflow B
  const wfBFail = await service.composeWorkflow({
    db: null,
    principal: PRINCIPAL,
    kind: 'saved',
    name: 'Workflow B Fail',
    definition: {
      nodes: [
        { id: 'c', kind: 'capability_endpoint', capabilityCategory: 'stock', capabilityId: 'atax-platform', endpointId: 'mock_create_doc', input: { title: 'Bad', fail: true } },
      ],
      edges: [],
      outputNodeId: 'c',
    },
  });
  const wfCFail = await service.composeWorkflow({
    db: null,
    principal: PRINCIPAL,
    kind: 'temporary',
    name: 'Workflow C Fail',
    definition: {
      nodes: [
        { id: 'run_b_fail', kind: 'sub_workflow', workflowId: wfBFail.workflowId, input: {} },
      ],
      edges: [],
      outputNodeId: 'run_b_fail',
    },
  });
  const failReceipt = await service.executeWorkflow({ db: null, principal: PRINCIPAL, workflowId: wfCFail.workflowId });
  assert.equal(failReceipt.status, 'failed');
  assert.ok(failReceipt.failure);
});

test('Cycle detection, persistence across service restart, and MCP entrypoint operations', async () => {
  const sharedStore = createWorkflowPersistenceStore();
  const { service: svc1 } = makeService(sharedStore);

  const w1 = await svc1.composeWorkflow({
    db: null,
    principal: PRINCIPAL,
    kind: 'saved',
    name: 'W1',
    definition: {
      nodes: [{ id: 'a', kind: 'capability_endpoint', capabilityCategory: 'stock', capabilityId: 'atax-platform', endpointId: 'mock_discover_app', input: { appName: 'App1' } }],
      edges: [],
      outputNodeId: 'a',
    },
  });

  // 6. Persistence across restart (new service instance with same backing store)
  const { service: svc2 } = makeService(sharedStore);
  const inspected = await svc2.inspectWorkflow({ db: null, principal: PRINCIPAL, workflowId: w1.workflowId });
  assert.equal(inspected.workflowId, w1.workflowId);
  assert.ok(inspected.graphSignature.startsWith('wf_sig_'));

  // 8. Indirect cycle detection: W2 calls W1, then editing W1 to call W2 must fail
  const w2 = await svc2.composeWorkflow({
    db: null,
    principal: PRINCIPAL,
    kind: 'saved',
    name: 'W2',
    definition: {
      nodes: [{ id: 'call_w1', kind: 'sub_workflow', workflowId: w1.workflowId, input: {} }],
      edges: [],
      outputNodeId: 'call_w1',
    },
  });
  await assert.rejects(
    () => svc2.editWorkflow({
      db: null,
      principal: PRINCIPAL,
      workflowId: w1.workflowId,
      patch: {
        nodes: [{ id: 'call_w2', kind: 'sub_workflow', workflowId: w2.workflowId, input: {} }],
        edges: [],
        outputNodeId: 'call_w2',
      },
    }),
    /cycle/i
  );

  // 11. MCP entrypoint exposes search, deprecate, and reuse-first discover
  const tool = createSingleWorkflowTool({
    service: svc2,
    canUseScope: () => true,
    invokeTool: async (tool, args, db, principal) => (typeof tool === 'object' ? tool.invoke(args, db, principal) : makeMockTools().find((t) => t.name === tool).invoke(args, db, principal)),
  });
  const ops = await tool.invoke({ operation: 'operations.list', input: {} }, null, PRINCIPAL);
  const opNames = ops.operations.map((o) => o.name);
  assert.ok(opNames.includes('search'));
  assert.ok(opNames.includes('deprecate'));
  assert.ok(opNames.includes('discover'));
  assert.ok(opNames.includes('compose'));

  const searchOut = await tool.invoke({ operation: 'search', input: { query: 'W1' } }, null, PRINCIPAL);
  assert.ok(searchOut.workflows.some((w) => w.id === w1.workflowId));

  // Helper sanity checks
  assert.equal(extractWorkflowDependencies(null).length, 0);
  assert.equal(findEquivalentWorkflowMatches(null, []).length, 0);
  const depRecord = applyWorkflowDeprecation({
    workflow: { id: 'w_x', ownerId: PRINCIPAL.id, revision: 1, status: 'draft' },
    ownerId: PRINCIPAL.id,
    reason: 'old',
  });
  assert.equal(depRecord.status, 'deprecated');
});
