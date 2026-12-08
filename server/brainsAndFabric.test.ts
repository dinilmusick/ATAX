import test from 'node:test';
import assert from 'node:assert/strict';
import {
  computeSemanticFabricDistortion,
  computeDistortedFabricSimilarity,
  computeProximityGhostWires,
  suggestCapabilitiesAndWorkflowsInFabric,
} from '../src/utils/domainSpace.ts';
import {
  createBrain,
  deleteBrain,
  ensureNodeAnimationSeed,
  ensureNodeAnimationSeeds,
  isSemanticFabricScope,
  listBrains,
  updateBrain,
  createWorkflow,
  deleteWorkflow,
  addStickyNote,
  deleteStickyNote,
  addCustomDomainNode,
  deleteCustomDomainNode,
  computeScopeFabricAndGhostWires,
} from '../tools/atax-mcp/visual-store.mjs';
import { dispatchDomainSpaceRequest } from './domainSpaceService.ts';
import { ATAX_MODULES } from '../shared/atax-module-registry.mjs';

test('Module registry renames Visions tab label to Brains while keeping fixed 7-endpoint MCP surface', () => {
  assert.equal(ATAX_MODULES.length, 7);
  const brainsModule = ATAX_MODULES.find((m) => m.id === 'visions');
  assert.ok(brainsModule);
  assert.equal(brainsModule.label, 'Brains');
  assert.equal(brainsModule.toolName, 'atax_module_visions');
});

test('64D spatial semantic fabric distorts when a tagged sticky note or vision moves close (without edges)', () => {
  const farNodes = [
    { id: 'v-1', kind: 'vision', title: 'Core Engine', x: 0, y: 0, domainTags: ['architecture', 'runtime'] },
    { id: 'sn-1', kind: 'sticky_note', title: 'Audio Note', x: 1200, y: 0, domainTags: ['audio', 'dsp', 'synth'] },
  ];
  const nearNodes = [
    { id: 'v-1', kind: 'vision', title: 'Core Engine', x: 0, y: 0, domainTags: ['architecture', 'runtime'] },
    { id: 'sn-1', kind: 'sticky_note', title: 'Audio Note', x: 140, y: 30, domainTags: ['audio', 'dsp', 'synth'] },
  ];

  const farFabric = computeSemanticFabricDistortion(farNodes, []);
  const nearFabric = computeSemanticFabricDistortion(nearNodes, []);

  assert.equal(farFabric.dims, 64);
  assert.equal(farFabric.pairPullCount, 0);
  assert.equal(farFabric.distortedTagCount, 0);

  assert.ok(nearFabric.pairPullCount >= 1);
  assert.ok(nearFabric.distortedTagCount >= 4);
  assert.ok(nearFabric.nodeStatesById['v-1'].distortionMagnitude > 0);

  const farSim = computeDistortedFabricSimilarity({ nodeId: 'v-1', domainTags: ['architecture', 'runtime'] }, ['audio', 'dsp'], farFabric);
  const nearSim = computeDistortedFabricSimilarity({ nodeId: 'v-1', domainTags: ['architecture', 'runtime'] }, ['audio', 'dsp'], nearFabric);

  assert.ok(nearSim.similarity > farSim.similarity, `Expected near similarity (${nearSim.similarity}) > far (${farSim.similarity})`);
  assert.ok(nearSim.fabricMatchedTags.includes('audio') || nearSim.fabricMatchedTags.includes('dsp'));
});

test('Tab auto-suggestions rank BOTH Capabilities and Capability Workflows from distorted 64D semantic fabric', () => {
  const nearNodes = [
    { id: 'v-1', kind: 'vision', title: 'Core Engine', x: 100, y: 100, domainTags: ['runtime'] },
    { id: 'sn-1', kind: 'sticky_note', title: 'Audio DSP Rules', x: 200, y: 120, domainTags: ['audio', 'dsp'] },
  ];
  const fabric = computeSemanticFabricDistortion(nearNodes, []);

  const capabilities = [
    {
      id: 'cap-audio',
      slug: 'audio-dsp-renderer',
      name: 'Audio DSP Renderer',
      description: 'Real-time audio DSP synthesis and mastering pipeline',
      status: 'active' as const,
      skills: [],
      endpoints: [],
      mcpServers: [],
      mcpExports: [],
    },
    {
      id: 'cap-billing',
      slug: 'stripe-billing',
      name: 'Stripe Billing',
      description: 'Subscription billing and invoicing',
      status: 'active' as const,
      skills: [],
      endpoints: [],
      mcpServers: [],
      mcpExports: [],
    },
  ];

  const workflows = [
    {
      id: 'wf-audio-master',
      name: 'Audio Mastering Pipeline',
      description: 'Automated audio dsp mastering workflow',
      tags: ['audio', 'dsp'],
      capabilitySlugs: ['audio-dsp-renderer'],
    },
  ];

  const suggestions = suggestCapabilitiesAndWorkflowsInFabric(
    { id: 'v-1', title: 'Core Engine', domainTags: ['runtime'] },
    capabilities as any,
    workflows,
    fabric,
    { includeWorkflows: true, minScore: 0.05 },
  );

  assert.ok(suggestions.some((s) => s.kind === 'capability' && s.slug === 'audio-dsp-renderer'));
  assert.ok(suggestions.some((s) => s.kind === 'workflow' && s.targetId === 'wf-audio-master'));
  const audioCap = suggestions.find((s) => s.slug === 'audio-dsp-renderer')!;
  const billingCap = suggestions.find((s) => s.slug === 'stripe-billing');
  if (billingCap) {
    assert.ok(audioCap.score > billingCap.score);
  }
});

test('Proximity magnetic ghost wires detect nearby sticky notes & visions and clear once connected', () => {
  const nodes = [
    { id: 'v-1', kind: 'vision', title: 'Vision Alpha', x: 0, y: 0, width: 260, height: 140 },
    { id: 'sn-1', kind: 'sticky_note', noteType: 'rule_set', title: 'Rules', x: 180, y: 20, width: 220, height: 140 },
  ];

  const wiresBefore = computeProximityGhostWires(nodes, [], { magneticRadius: 340 });
  assert.equal(wiresBefore.length, 1);
  assert.equal(wiresBefore[0].source, 'sn-1');
  assert.equal(wiresBefore[0].target, 'v-1');
  assert.equal(wiresBefore[0].targetHandle, 'in-ctx');
  assert.equal(wiresBefore[0].label, 'rule_set');

  const wiresAfter = computeProximityGhostWires(nodes, [{ source: 'sn-1', target: 'v-1' }], { magneticRadius: 340 });
  assert.equal(wiresAfter.length, 0);
});

test('Multi-Brain CRUD, Goal-vs-Task fabric scoping, and backend-persisted node animationSeeds', async () => {
  const brain = createBrain({ name: 'DSP Research Brain', description: 'Isolated audio brain', tags: ['dsp', 'audio'] });
  assert.ok(brain.id.startsWith('brain-'));
  assert.equal(brain.scopeKey, `visions:brain:${brain.id}`);

  const all = listBrains();
  assert.ok(all.some((b) => b.id === 'brain-default'));
  assert.ok(all.some((b) => b.id === brain.id));

  const updated = updateBrain(brain.id, { name: 'DSP Research Brain v2' });
  assert.equal(updated?.name, 'DSP Research Brain v2');

  assert.equal(isSemanticFabricScope('visions:root'), true);
  assert.equal(isSemanticFabricScope(brain.scopeKey), true);
  assert.equal(isSemanticFabricScope('visions:vision:v-123'), true);
  assert.equal(isSemanticFabricScope('visions:goal:g-123'), false);
  assert.equal(isSemanticFabricScope('visions:task:t-123'), false);

  const s1 = ensureNodeAnimationSeed('node-seed-test-a');
  const s1Again = ensureNodeAnimationSeed('node-seed-test-a');
  assert.equal(s1, s1Again);
  assert.ok(Number.isInteger(s1) && s1 > 0);

  const batch = ensureNodeAnimationSeeds(['node-seed-test-a', 'node-seed-test-b']);
  assert.equal(batch['node-seed-test-a'], s1);
  assert.ok(Number.isInteger(batch['node-seed-test-b']) && batch['node-seed-test-b'] > 0);

  const sn = addStickyNote({
    scopeKey: brain.scopeKey,
    text: 'Audio synthesis constraints',
    x: 100,
    y: 100,
    domainTags: ['audio', 'dsp'],
  });
  const vn = addCustomDomainNode({
    scopeKey: brain.scopeKey,
    domainKind: 'vision',
    title: 'Synth Vision',
    x: 200,
    y: 110,
    domainTags: ['runtime'],
  });
  assert.ok(Number.isInteger(sn.animationSeed) && sn.animationSeed > 0);
  assert.ok(Number.isInteger(vn.animationSeed) && vn.animationSeed > 0);

  const wf = createWorkflow({ name: 'Audio Synth Workflow', description: 'audio dsp synthesis' });
  const scopeCheck = computeScopeFabricAndGhostWires(brain.scopeKey);
  assert.equal(scopeCheck.fabricEnabled, true);
  assert.ok((scopeCheck.fabric?.pairPullCount ?? 0) >= 1);
  assert.ok(scopeCheck.ghostWires.length >= 1);

  const brainsGet = await dispatchDomainSpaceRequest(new Request('http://localhost/api/domain-space/brains'), {});
  assert.equal(brainsGet?.status, 200);
  assert.ok(Array.isArray((brainsGet?.body as any)?.brains));

  const seedsPost = await dispatchDomainSpaceRequest(
    new Request('http://localhost/api/domain-space/node-seeds', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ nodeIds: ['node-seed-test-a', 'node-seed-test-c'] }),
    }),
    {},
  );
  assert.equal(seedsPost?.status, 200);
  assert.equal((seedsPost?.body as any)?.seeds?.['node-seed-test-a'], s1);

  deleteWorkflow(wf.id);
  deleteStickyNote(sn.id);
  deleteCustomDomainNode(vn.id);
  assert.equal(deleteBrain(brain.id), true);
  assert.throws(() => deleteBrain('brain-default'));
});
