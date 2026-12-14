import test, { beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import {
  computeSemanticFabricDistortion,
  computeSemanticFabricLayout2D,
  computeDistortedFabricSimilarity,
  computeProximityGhostWires,
  buildAmbientSemanticCapabilityNodes,
  computeProximityAutoEdges,
  computeDefaultFabricCapabilityConnections,
  makeSemanticCapabilityNodeId,
  suggestCapabilitiesAndWorkflowsInFabric,
} from '../src/utils/domainSpace.ts';
import {
  createBrain,
  createWorkingBrain,
  breakProximityEdge,
  deleteBrain,
  deleteCustomEdge,
  getAutoConnectProximity,
  listBrokenProximityEdges,
  restoreProximityEdge,
  setAutoConnectProximity,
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
  addCustomEdge,
  createCapabilityInStore,
  deleteCapabilityFromStore,
  getWorkingBrain,
  getWorkingBrainViewport,
  jumpWorkingBrainViewport,
  reconcileScopeSemanticSpace,
  ejectWorkingBrain,
} from '../tools/atax-mcp/visual-store.mjs';
import { buildCortexContextPush } from '../tools/atax-mcp/preemptive-guidance.mjs';
import { dispatchDomainSpaceRequest } from './domainSpaceService.ts';
import { ATAX_MODULES } from '../shared/atax-module-registry.mjs';

let workingBrainFixtureIndex = 0;
let testWorkingBrainId = '';
beforeEach(() => {
  const created = createWorkingBrain({
    name: `Explicit Fabric Test Working Brain ${++workingBrainFixtureIndex}`,
    description: 'Per-test explicit Working Brain fixture',
  });
  testWorkingBrainId = created.workingBrain.id;
});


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
  assert.ok((farFabric.coOccurrencePullCount ?? 0) >= 4);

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

test('64D semantic layout places dog+cat node equidistant from both tags and co-occurrence + wires pull tags & nodes closer', () => {
  const baselineLayout = computeSemanticFabricLayout2D(
    [
      { id: 'pet-hub', kind: 'vision', title: 'Pet Hub', domainTags: ['dog', 'cat'], width: 300, height: 140 },
    ],
    [],
    { coOccurrenceBoost: 0 },
  );
  const coTaggedLayout = computeSemanticFabricLayout2D(
    [
      { id: 'pet-hub', kind: 'vision', title: 'Pet Hub', domainTags: ['dog', 'cat'], width: 300, height: 140 },
    ],
    [],
  );

  const dogPin = coTaggedLayout.tagPositions2D['dog'];
  const catPin = coTaggedLayout.tagPositions2D['cat'];
  const petCenter = coTaggedLayout.semanticCentersById['pet-hub'];
  assert.ok(dogPin && catPin && petCenter);

  const dDog = Math.hypot(petCenter.x - dogPin.x, petCenter.y - dogPin.y);
  const dCat = Math.hypot(petCenter.x - catPin.x, petCenter.y - catPin.y);
  assert.ok(
    Math.abs(dDog - dCat) <= 2.5,
    `Expected ['dog','cat'] node to sit equidistant from both pins (dDog=${dDog}, dCat=${dCat})`,
  );

  const baseTagDist = Math.hypot(
    baselineLayout.tagPositions2D['dog'].x - baselineLayout.tagPositions2D['cat'].x,
    baselineLayout.tagPositions2D['dog'].y - baselineLayout.tagPositions2D['cat'].y,
  );
  const warpedTagDist = Math.hypot(dogPin.x - catPin.x, dogPin.y - catPin.y);
  assert.ok(
    warpedTagDist < baseTagDist,
    `Expected co-occurring tags in one node to pull pins closer (${warpedTagDist} < ${baseTagDist})`,
  );

  // Separate nodes wired together pull both their distinct tags and their 2D positions closer
  const twoNodes = [
    { id: 'n-dog', kind: 'vision', title: 'Canine', domainTags: ['dog'], width: 300, height: 140 },
    { id: 'n-quantum', kind: 'sticky_note', title: 'Quantum', domainTags: ['quantum'], width: 220, height: 164 },
  ];
  const unwired = computeSemanticFabricLayout2D(twoNodes, [], { resolveCollisions: false });
  const wired = computeSemanticFabricLayout2D(
    twoNodes,
    [{ source: 'n-dog', target: 'n-quantum' }],
    { resolveCollisions: false },
  );

  const nodeDistUnwired = Math.hypot(
    unwired.semanticCentersById['n-dog'].x - unwired.semanticCentersById['n-quantum'].x,
    unwired.semanticCentersById['n-dog'].y - unwired.semanticCentersById['n-quantum'].y,
  );
  const nodeDistWired = Math.hypot(
    wired.semanticCentersById['n-dog'].x - wired.semanticCentersById['n-quantum'].x,
    wired.semanticCentersById['n-dog'].y - wired.semanticCentersById['n-quantum'].y,
  );
  assert.ok(
    nodeDistWired < nodeDistUnwired,
    `Expected wiring nodes together to contract semantic distance (${nodeDistWired} < ${nodeDistUnwired})`,
  );
  assert.ok(
    Array.isArray(wired.fabric.nodeStatesById['n-dog']?.emergentTags),
  );
  assert.ok(
    wired.fabric.nodeStatesById['n-dog'].distortionMagnitude >
      unwired.fabric.nodeStatesById['n-dog'].distortionMagnitude,
  );
});

test('Default capability auto-wiring attaches & respects dismissals, and sticky notes auto-wire by proximity', () => {
  const layout = computeSemanticFabricLayout2D(
    [
      { id: 'v-dog', kind: 'vision', title: 'Canine Care', domainTags: ['dog'], width: 300, height: 140 },
      { id: 'n-vet', kind: 'sticky_note', title: 'Vet Notes', domainTags: ['dog', 'veterinary'], width: 220, height: 164 },
      { id: 'n-far', kind: 'sticky_note', title: 'Space Probe', domainTags: ['orbital', 'telemetry'], width: 220, height: 164 },
    ],
    [{ source: 'v-dog', target: 'n-vet' }],
  );

  const caps = [
    {
      id: 'cap-dog',
      slug: 'dog-groomer',
      name: 'Dog Care Tool',
      description: 'dog veterinary grooming and canine health monitoring',
      status: 'active' as const,
      skills: [],
      endpoints: [],
      mcpServers: [],
      mcpExports: [],
    },
    {
      id: 'cap-unrelated',
      slug: 'crypto-ledger',
      name: 'Crypto Ledger',
      description: 'blockchain invoice auditing',
      status: 'active' as const,
      skills: [],
      endpoints: [],
      mcpServers: [],
      mcpExports: [],
    },
  ];

  const capResult = computeDefaultFabricCapabilityConnections(
    [{ id: 'v-dog', title: 'Canine Care', domainTags: ['dog'], position: layout.positionsById['v-dog'] }],
    caps as any,
    layout.fabric,
    [],
    [],
    [],
    'visions:root',
  );
  assert.equal(capResult.attachments.length, 1);
  assert.equal(capResult.attachments[0].targetSlug, 'dog-groomer');
  assert.equal(capResult.edges.length, 1);
  assert.equal(capResult.edges[0].target, 'v-dog');
  assert.equal(capResult.edges[0].sourceHandle, 'out-cap:capabilities');
  assert.equal(capResult.edges[0].targetHandle, 'in-cap:capabilities');

  const dismissedCapResult = computeDefaultFabricCapabilityConnections(
    [{ id: 'v-dog', title: 'Canine Care', domainTags: ['dog'], position: layout.positionsById['v-dog'] }],
    caps as any,
    layout.fabric,
    [],
    [],
    ['v-dog::dog-groomer'],
    'visions:root',
  );
  assert.equal(dismissedCapResult.attachments.length, 0);
  assert.equal(dismissedCapResult.edges.length, 0);

  // Sticky proximity auto-wiring: near note connects, far note does not, dismissed edge is skipped
  const proxEdges = computeProximityAutoEdges(
    [
      { id: 'v-1', kind: 'vision', x: 0, y: 0, width: 300, height: 140 },
      { id: 'sn-near', kind: 'sticky_note', noteType: 'rule_set', x: 240, y: 10, width: 220, height: 164 },
      { id: 'sn-far', kind: 'sticky_note', noteType: 'context', x: 1600, y: 1200, width: 220, height: 164 },
    ],
    [],
    [],
    { scopeKey: 'visions:root' },
  );
  assert.equal(proxEdges.length, 1);
  assert.equal(proxEdges[0].id, 'auto-prox:sn-near->v-1');
  assert.equal(proxEdges[0].sourceHandle, 'out-ctx:context');
  assert.equal(proxEdges[0].targetHandle, 'in-ctx:context');
  assert.equal(proxEdges[0].label, 'rule_set');

  const separated = computeProximityAutoEdges(
    [
      { id: 'v-1', kind: 'vision', x: 0, y: 0, width: 300, height: 140 },
      { id: 'sn-near', kind: 'sticky_note', noteType: 'rule_set', x: 1200, y: 900, width: 220, height: 164 },
    ],
    proxEdges,
    [],
    { scopeKey: 'visions:root' },
  );
  assert.equal(separated.length, 0);

  const dismissedProx = computeProximityAutoEdges(
    [
      { id: 'v-1', kind: 'vision', x: 0, y: 0, width: 300, height: 140 },
      { id: 'sn-near', kind: 'sticky_note', noteType: 'rule_set', x: 240, y: 10, width: 220, height: 164 },
    ],
    [],
    ['auto-prox:sn-near->v-1'],
    { scopeKey: 'visions:root' },
  );
  assert.equal(dismissedProx.length, 0);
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

test('Capabilities exist ambiently in semantic space without spawning, connect/break exclusively by proximity, and keep Vision-Vision, Goal-Goal, and Flow Control voluntary', () => {
  const caps = [
    {
      id: 'cap-dog',
      slug: 'canine-care',
      name: 'Canine Care',
      description: 'dog health and dog grooming',
      status: 'active' as const,
      skills: [],
      endpoints: [],
      mcpServers: [],
      mcpExports: [],
    },
    {
      id: 'cap-orbit',
      slug: 'orbital-telemetry',
      name: 'Orbital Telemetry',
      description: 'satellite orbital telemetry and thruster burns',
      status: 'active' as const,
      skills: [],
      endpoints: [],
      mcpServers: [],
      mcpExports: [],
    },
    {
      id: 'cap-disabled',
      slug: 'disabled-cap',
      name: 'Disabled Tool',
      description: 'dog disabled tool',
      status: 'disabled' as const,
      skills: [],
      endpoints: [],
      mcpServers: [],
      mcpExports: [],
    },
  ];

  // 1. Capabilities materialize ambiently in semantic space without manual spawning
  const ambientCaps = buildAmbientSemanticCapabilityNodes(caps as any);
  assert.equal(ambientCaps.length, 2, 'Active capabilities exist ambiently; disabled capabilities excluded');
  assert.equal(ambientCaps[0].id, makeSemanticCapabilityNodeId('canine-care'));
  assert.ok(ambientCaps[0].domainTags.length > 0);

  // 2. Layout Visions, Sticky Notes, Flow Control, and Ambient Capabilities in 64D fabric
  const baseSemanticNodes = [
    { id: 'v-dog', kind: 'vision', title: 'Dog Care Vision', domainTags: ['dog'], width: 300, height: 140 },
    { id: 'v-dog-2', kind: 'vision', title: 'Dog Park Vision', domainTags: ['dog'], width: 300, height: 140 },
    { id: 'g-dog-1', kind: 'goal', title: 'Goal 1', domainTags: ['dog'], width: 300, height: 132 },
    { id: 'g-dog-2', kind: 'goal', title: 'Goal 2', domainTags: ['dog'], width: 300, height: 132 },
    { id: 'sn-dog', kind: 'sticky_note', noteType: 'context', title: 'Dog Context', domainTags: ['dog'], width: 220, height: 164 },
    { id: 'fc-router', kind: 'single_in_multi_out', title: 'Flow Router', domainTags: ['dog'], width: 220, height: 120 },
    ...ambientCaps.map((c) => ({
      id: c.id,
      kind: c.kind,
      title: c.title,
      domainTags: c.domainTags,
      width: c.width,
      height: c.height,
    })),
  ];

  const layout = computeSemanticFabricLayout2D(baseSemanticNodes, []);
  const laidOut = baseSemanticNodes.map((n) => ({
    ...n,
    x: layout.positionsById[n.id].x,
    y: layout.positionsById[n.id].y,
  }));

  const edgesNear = computeProximityAutoEdges(laidOut, [], [], {
    scopeKey: 'visions:root',
    fabric: layout.fabric,
  });

  // Sticky note -> nearby Vision/Goal connects by proximity
  const stickyEdge = edgesNear.find(
    (e) => e.source === 'sn-dog' && (e.target === 'v-dog' || e.target === 'v-dog-2' || e.target === 'g-dog-1' || e.target === 'g-dog-2'),
  );
  assert.ok(stickyEdge, 'Nearby sticky note auto-connects to a nearby Vision/Goal');
  // Ambient Capability -> Vision/Goal connects by proximity
  assert.ok(
    edgesNear.some((e) => e.id === `auto-prox-cap:${makeSemanticCapabilityNodeId('canine-care')}->v-dog`),
    'Nearby ambient capability auto-connects to Vision',
  );
  // Unrelated distant capability does NOT connect
  assert.ok(
    !edgesNear.some((e) => e.source === makeSemanticCapabilityNodeId('orbital-telemetry') && e.target === 'v-dog'),
    'Distant unrelated capability does not connect to Dog Vision',
  );
  // Voluntary-only rule: NEVER auto-connect Vision-Vision, Goal-Goal, or Flow Control
  assert.ok(
    !edgesNear.some((e) => (e.source === 'v-dog' && e.target === 'v-dog-2') || (e.source === 'v-dog-2' && e.target === 'v-dog')),
    'Vision-to-Vision must remain voluntary (never auto-connected by proximity)',
  );
  assert.ok(
    !edgesNear.some((e) => (e.source === 'g-dog-1' && e.target === 'g-dog-2') || (e.source === 'g-dog-2' && e.target === 'g-dog-1')),
    'Goal-to-Goal must remain voluntary (never auto-connected by proximity)',
  );
  assert.ok(
    !edgesNear.some((e) => e.source === 'fc-router' || e.target === 'fc-router'),
    'Flow control nodes must remain voluntary (never auto-connected by proximity)',
  );

  // 3. Automatic breaking when tags change & nodes move out of proximity
  const driftedTargetIds = new Set(['v-dog', stickyEdge.target]);
  const movedBase = baseSemanticNodes.map((n) =>
    driftedTargetIds.has(n.id)
      ? { ...n, domainTags: ['quantum-cryptography'] }
      : n,
  );
  const movedLayout = computeSemanticFabricLayout2D(movedBase, []);
  const movedNodes = movedBase.map((n) => ({
    ...n,
    x: movedLayout.positionsById[n.id].x + (driftedTargetIds.has(n.id) ? 5000 : 0),
    y: movedLayout.positionsById[n.id].y + (driftedTargetIds.has(n.id) ? 5000 : 0),
  }));
  const edgesAfterDrift = computeProximityAutoEdges(movedNodes, edgesNear, [], {
    scopeKey: 'visions:root',
    fabric: movedLayout.fabric,
  });
  assert.ok(
    !edgesAfterDrift.some((e) => e.id === stickyEdge.id),
    'Sticky note proximity connection automatically breaks when target moves out of proximity',
  );
  assert.ok(
    !edgesAfterDrift.some((e) => e.id === `auto-prox-cap:${makeSemanticCapabilityNodeId('canine-care')}->v-dog`),
    'Capability proximity connection automatically breaks when Vision moves out of proximity',
  );
});

test('Explicit breaking & restoring of proximity connections works via MCP visual-store and suppresses re-connection', () => {
  assert.equal(getAutoConnectProximity(), true, 'Auto-connect proximity defaults to ON');
  setAutoConnectProximity(false);
  assert.equal(getAutoConnectProximity(), false);
  setAutoConnectProximity(true);
  assert.equal(getAutoConnectProximity(), true);

  const capNodeId = makeSemanticCapabilityNodeId('canine-care');
  const breakRes = breakProximityEdge({
    scopeKey: 'visions:root',
    source: capNodeId,
    target: 'v-dog',
    kind: 'capability',
    reason: 'User prefers manual override',
    brokenBy: 'mcp',
  });
  assert.equal(breakRes.success, true);
  assert.equal(breakRes.brokenEdge.id, `auto-prox-cap:${capNodeId}->v-dog`);

  const brokenList = listBrokenProximityEdges('visions:root');
  assert.ok(brokenList.some((b) => b.id === `auto-prox-cap:${capNodeId}->v-dog`));

  // Proximity engine respects brokenEdges and does NOT reconnect
  const proxNodes = [
    { id: 'v-dog', kind: 'vision', domainTags: ['dog'], x: 0, y: 0, width: 300, height: 140 },
    { id: capNodeId, kind: 'capability', domainTags: ['dog'], x: 40, y: 10, width: 210, height: 108 },
    { id: 'sn-dog', kind: 'sticky_note', noteType: 'context', domainTags: ['dog'], x: 30, y: 20, width: 220, height: 164 },
  ];
  const edgesWhileBroken = computeProximityAutoEdges(proxNodes, [], [], {
    scopeKey: 'visions:root',
    brokenEdges: brokenList,
  });
  assert.ok(!edgesWhileBroken.some((e) => e.source === capNodeId && e.target === 'v-dog'));
  assert.ok(edgesWhileBroken.some((e) => e.id === 'auto-prox:sn-dog->v-dog'));

  // Deleting an auto-prox edge via deleteCustomEdge also suppresses it
  const delRes = deleteCustomEdge('auto-prox:sn-dog->v-dog');
  assert.equal(delRes.suppressedProximity, true);
  assert.ok(listBrokenProximityEdges('visions:root').some((b) => b.id === 'auto-prox:sn-dog->v-dog'));

  // Restoring re-enables proximity auto-connect
  const restoreCap = restoreProximityEdge({ id: `auto-prox-cap:${capNodeId}->v-dog` });
  assert.equal(restoreCap.restored, true);
  const restoreSticky = restoreProximityEdge({ source: 'sn-dog', target: 'v-dog', scopeKey: 'visions:root' });
  assert.equal(restoreSticky.restored, true);

  const edgesRestored = computeProximityAutoEdges(proxNodes, [], [], {
    scopeKey: 'visions:root',
    brokenEdges: listBrokenProximityEdges('visions:root'),
  });
  assert.ok(edgesRestored.some((e) => e.id === `auto-prox-cap:${capNodeId}->v-dog`));
  assert.ok(edgesRestored.some((e) => e.id === 'auto-prox:sn-dog->v-dog'));
});


test('Working Brain MCP semantic space: creating a Vision immediately binds matching Capabilities & Memories, voluntary wires pull distant nodes/tags closer in 64D & 2D, and _cortex injects full Working Brain context', () => {
  const ejectedFresh = ejectWorkingBrain({ workingBrainId: testWorkingBrainId, skipArchive: true, nextName: 'Test Working Brain' });
  testWorkingBrainId = ejectedFresh.workingBrain.id;
  const wbScope = getWorkingBrain(testWorkingBrainId).scopeKey;
  assert.ok(wbScope.startsWith('visions:working:'), `expected working brain scope, got ${wbScope}`);

  const dogCap = createCapabilityInStore({
    slug: 'test-dog-trainer',
    name: 'Dog Trainer Tool',
    description: 'Train and care for canine pets',
    metadata: { domainTags: ['dog', 'canine'] },
  });
  const k8sCap = createCapabilityInStore({
    slug: 'test-k8s-deployer',
    name: 'Kubernetes Cluster Deployer',
    description: 'Deploy containers to kubernetes clusters',
    metadata: { domainTags: ['kubernetes', 'cluster'] },
  });
  const k8sCapNodeId = makeSemanticCapabilityNodeId(k8sCap.slug);

  try {
    const dogMemory = addStickyNote({
      scopeKey: wbScope,
      noteType: 'memory',
      name: 'Dog Care Memory',
      text: 'Walk the dog twice a day and track canine nutrition.',
      domainTags: ['dog'],
    });
    const financeMemory = addStickyNote({
      scopeKey: wbScope,
      noteType: 'memory',
      name: 'Quarterly Finance Ledger',
      text: 'Reconcile invoices and tax filings.',
      domainTags: ['finance', 'accounting'],
    });
    const dogRuleSet = addStickyNote({
      scopeKey: wbScope,
      noteType: 'rule_set',
      name: 'Canine Safety Rules',
      rules: ['Always verify leash safety', 'Log vet visits'],
      domainTags: ['dog'],
    });

    const dogVision = addCustomDomainNode({
      scopeKey: wbScope,
      domainKind: 'vision',
      title: 'Dog Companion App',
      domainTags: ['dog'],
    });
    const distantVision = addCustomDomainNode({
      scopeKey: wbScope,
      domainKind: 'vision',
      title: 'Deep Space Telescope',
      domainTags: ['astronomy', 'telescope'],
    });

    const initial = reconcileScopeSemanticSpace(wbScope, { persist: true });
    const visionBinding = initial.bindingsByNodeId[dogVision.id];
    assert.ok(visionBinding, 'dogVision should have semantic bindings immediately');

    // 1. Immediate proximity binding
    assert.ok(
      visionBinding.boundCapabilities.some((c: any) => c.slug === 'test-dog-trainer' && c.via === 'proximity'),
      'Vision with tag dog must immediately bind nearby dog-trainer capability by proximity',
    );
    assert.ok(
      !visionBinding.boundCapabilities.some((c: any) => c.slug === 'test-k8s-deployer'),
      'Distant kubernetes capability must NOT auto-connect to dog vision before wiring',
    );
    assert.ok(
      visionBinding.boundMemories.some((m: any) => m.id === dogMemory.id && m.via === 'proximity'),
      'Vision with tag dog must immediately bind nearby dog memory by proximity',
    );
    assert.ok(
      !visionBinding.boundMemories.some((m: any) => m.id === financeMemory.id),
      'Distant finance memory must NOT auto-connect to dog vision before wiring',
    );
    assert.ok(
      visionBinding.boundRuleSets.some((r: any) => r.id === dogRuleSet.id && r.via === 'proximity'),
      'Vision with tag dog must immediately bind nearby dog rule_set by proximity',
    );

    const dot64 = (a: number[], b: number[]) => a.reduce((sum, v, i) => sum + v * (b[i] || 0), 0);
    const dist2D = (pos: any, aId: string, bId: string) =>
      Math.hypot((pos[aId].cx ?? pos[aId].x) - (pos[bId].cx ?? pos[bId].x), (pos[aId].cy ?? pos[aId].y) - (pos[bId].cy ?? pos[bId].y));

    const simDogK8sBefore = dot64(initial.fabric.tagVectors64['dog'], initial.fabric.tagVectors64['kubernetes']);
    const simDogFinanceBefore = dot64(initial.fabric.tagVectors64['dog'], initial.fabric.tagVectors64['finance']);
    const simDogAstroBefore = dot64(initial.fabric.tagVectors64['dog'], initial.fabric.tagVectors64['astronomy']);
    const distVisionK8sBefore = dist2D(initial.semanticCentersById, dogVision.id, k8sCapNodeId);
    const distVisionFinanceBefore = dist2D(initial.semanticCentersById, dogVision.id, financeMemory.id);

    // 2a. Voluntarily wire distant Vision -> Vision first and verify 64D + 2D convergence
    const distVisionAstroBefore = dist2D(initial.semanticCentersById, dogVision.id, distantVision.id);
    addCustomEdge({ scopeKey: wbScope, source: dogVision.id, target: distantVision.id, label: 'voluntary-vision' });
    const afterVisionWire = reconcileScopeSemanticSpace(wbScope, { persist: true });
    const simDogAstroAfterVision = dot64(afterVisionWire.fabric.tagVectors64['dog'], afterVisionWire.fabric.tagVectors64['astronomy']);
    const distVisionAstroAfterVision = dist2D(afterVisionWire.semanticCentersById, dogVision.id, distantVision.id);
    assert.ok(simDogAstroAfterVision > simDogAstroBefore + 0.05, `expected dog-astronomy 64D similarity to increase (${simDogAstroBefore} -> ${simDogAstroAfterVision})`);
    assert.ok(distVisionAstroAfterVision < distVisionAstroBefore, `expected wired vision to move closer (${distVisionAstroBefore} -> ${distVisionAstroAfterVision})`);

    // 2b. Voluntarily wire distant Capability -> Vision and distant Sticky Note -> Vision
    addCustomEdge({ scopeKey: wbScope, source: k8sCapNodeId, target: dogVision.id, label: 'voluntary-cap' });
    addCustomEdge({ scopeKey: wbScope, source: financeMemory.id, target: dogVision.id, label: 'voluntary-note' });

    const afterWire = reconcileScopeSemanticSpace(wbScope, { persist: true });

    const simDogK8sAfter = dot64(afterWire.fabric.tagVectors64['dog'], afterWire.fabric.tagVectors64['kubernetes']);
    const simDogFinanceAfter = dot64(afterWire.fabric.tagVectors64['dog'], afterWire.fabric.tagVectors64['finance']);
    const distVisionK8sAfter = dist2D(afterWire.semanticCentersById, dogVision.id, k8sCapNodeId);
    const distVisionFinanceAfter = dist2D(afterWire.semanticCentersById, dogVision.id, financeMemory.id);

    assert.ok(simDogK8sAfter > simDogK8sBefore + 0.05, `expected dog-kubernetes 64D similarity to increase (${simDogK8sBefore} -> ${simDogK8sAfter})`);
    assert.ok(simDogFinanceAfter > simDogFinanceBefore + 0.05, `expected dog-finance 64D similarity to increase (${simDogFinanceBefore} -> ${simDogFinanceAfter})`);

    assert.ok(distVisionK8sAfter < distVisionK8sBefore, `expected wired capability to move closer (${distVisionK8sBefore} -> ${distVisionK8sAfter})`);
    assert.ok(distVisionFinanceAfter < distVisionFinanceBefore, `expected wired sticky note to move closer (${distVisionFinanceBefore} -> ${distVisionFinanceAfter})`);

    // 3. Focal-viewport Working Brain context injection into _cortex.workingBrain
    const jumped = jumpWorkingBrainViewport({ nodeId: dogVision.id, targetId: dogVision.id, query: 'Dog Companion App' }, { workingBrainId: testWorkingBrainId, persist: false });
    const wbViewport = jumped.viewport || getWorkingBrainViewport({ workingBrainId: testWorkingBrainId, persist: false });
    const cortex = buildCortexContextPush('atax_visual_domain_node_create', { title: 'Dog Companion App' }, {
      workingBrain: getWorkingBrain(testWorkingBrainId),
      viewportContext: wbViewport,
      brains: [],
      episodicHistoryCount: 0,
    });
    assert.ok(cortex?.workingBrain, '_cortex.workingBrain must be populated');
    assert.equal(cortex.contextMode, 'focal_viewport');
    assert.equal(cortex.workingBrain.viewport?.focus?.id, dogVision.id);
    assert.ok(
      (cortex.workingBrain.viewport?.neighbors || []).length >= 2,
      'Focal viewport should expose wired neighbors around the focused Vision',
    );
  } finally {
    deleteCapabilityFromStore('test-dog-trainer');
    deleteCapabilityFromStore('test-k8s-deployer');
    const cleanupEjected = ejectWorkingBrain({ workingBrainId: testWorkingBrainId, skipArchive: true });
    testWorkingBrainId = cleanupEjected.workingBrain.id;
  }
});

test('3-level hierarchy: Vision inner space scopes capabilities/notes & seeds parent tag distortion; Goal task space uses plain graph', () => {
  const wb = getWorkingBrain(testWorkingBrainId);

  // Register two capabilities: one matching Vision tags ("canine"), one unrelated ("astrophysics")
  const caps = [
    {
      id: 'cap-canine',
      slug: 'canine-care',
      name: 'Canine Care',
      description: 'Dog care and veterinary tools',
      status: 'active',
      metadata: { domainTags: ['canine', 'veterinary'] },
    },
    {
      id: 'cap-astro',
      slug: 'astrophysics-sim',
      name: 'Astrophysics Simulator',
      description: 'Orbital mechanics and cosmology',
      status: 'active',
      metadata: { domainTags: ['astrophysics', 'cosmology'] },
    },
  ];

  // Create a parent Vision with tags ['canine', 'gardening'] and a matching sticky note in Working Brain
  const vision = addCustomDomainNode({
    scopeKey: wb.scopeKey,
    domainKind: 'vision',
    title: 'Pet & Garden Sanctuary',
    domainTags: ['canine', 'gardening'],
    x: 0,
    y: 0,
  });

  const parentNote = addStickyNote({
    scopeKey: wb.scopeKey,
    noteType: 'memory',
    name: 'Canine Feeding Schedule',
    text: 'Feed dogs twice daily with grain-free kibble',
    domainTags: ['canine', 'veterinary'],
    x: 0,
    y: 0,
  });

  const unrelatedNote = addStickyNote({
    scopeKey: wb.scopeKey,
    noteType: 'memory',
    name: 'Telescope Calibration',
    text: 'Align mirror for deep-sky cosmology',
    domainTags: ['astrophysics', 'cosmology'],
    x: 0,
    y: 0,
  });

  // Reconcile Working Brain so parent Vision binds canine-care capability & Canine Feeding Schedule note
  const wbRec = reconcileScopeSemanticSpace(wb.scopeKey, { persist: true, capabilities: caps });
  const visionBinding = wbRec.bindingsByNodeId[vision.id];
  assert.ok(
    visionBinding.boundCapabilities.some((c: any) => c.slug === 'canine-care'),
    'parent Vision should bind canine-care by proximity',
  );
  assert.ok(
    !visionBinding.boundCapabilities.some((c: any) => c.slug === 'astrophysics-sim'),
    'parent Vision should NOT bind unrelated astrophysics-sim',
  );
  assert.ok(
    visionBinding.boundMemories.some((m: any) => m.id === parentNote.id),
    'parent Vision should bind Canine Feeding Schedule note by proximity',
  );

  // Now enter the Vision inner space (Goal level): visions:vision:<vision.id>
  const visionInnerScope = `visions:vision:${vision.id}`;
  assert.equal(isSemanticFabricScope(visionInnerScope), true);

  // 1) Initial distortion from parent Vision's tags ['canine', 'gardening'] even BEFORE adding goals
  const initialVisionInner = reconcileScopeSemanticSpace(visionInnerScope, {
    persist: false,
    capabilities: caps,
  });
  assert.deepEqual(initialVisionInner.parentContextTags, ['canine', 'gardening']);
  assert.ok(
    initialVisionInner.fabric.warpedTagPairs.some(
      (p: any) =>
        p.viaParentVision === true &&
        ((p.tagA === 'canine' && p.tagB === 'gardening') ||
          (p.tagA === 'gardening' && p.tagB === 'canine')),
    ),
    'Vision inner semantic space must be distorted from the get-go by parent Vision tags',
  );

  // 2) Only capabilities attached to the parent Vision appear inside the Vision (NOT all global capabilities)
  const innerCapSlugs = initialVisionInner.ambientCapabilities.map((c: any) => c.targetSlug);
  assert.ok(innerCapSlugs.includes('canine-care'), 'parent-connected capability must appear in Vision inner space');
  assert.ok(
    !innerCapSlugs.includes('astrophysics-sim'),
    'unrelated global capability must NOT appear inside Vision inner space',
  );

  // 3) Create two Goals inside the Vision: one matching canine, one distant
  const canineGoal = addCustomDomainNode({
    scopeKey: visionInnerScope,
    domainKind: 'goal',
    parentId: vision.id,
    title: 'Automate Dog Feeding',
    domainTags: ['canine', 'veterinary'],
    x: 0,
    y: 0,
  });

  const gardenGoal = addCustomDomainNode({
    scopeKey: visionInnerScope,
    domainKind: 'goal',
    parentId: vision.id,
    title: 'Irrigate Herb Beds',
    domainTags: ['gardening', 'hydroponics'],
    x: 0,
    y: 0,
  });

  const beforeGoalWire = reconcileScopeSemanticSpace(visionInnerScope, {
    persist: true,
    capabilities: caps,
  });
  const canineGoalBinding = beforeGoalWire.bindingsByNodeId[canineGoal.id];
  assert.ok(
    canineGoalBinding.boundCapabilities.some((c: any) => c.slug === 'canine-care'),
    'Goal inside Vision should auto-connect to parent-scoped capability by proximity',
  );
  assert.ok(
    canineGoalBinding.boundMemories.some((m: any) => String(m.id).includes(parentNote.id)),
    'Goal inside Vision should auto-connect to inherited parent-Vision sticky note by proximity',
  );
  assert.ok(
    !canineGoalBinding.boundMemories.some((m: any) => String(m.id).includes(unrelatedNote.id)),
    'Unrelated root sticky note must NOT leak into Vision inner space',
  );

  // Voluntarily wiring two Goals inside the Vision further distorts the Vision inner 64D space
  const cos64 = (a: number[], b: number[]) => {
    let dot = 0, ma = 0, mb = 0;
    for (let i = 0; i < Math.min(a.length, b.length); i += 1) {
      dot += a[i] * b[i]; ma += a[i] * a[i]; mb += b[i] * b[i];
    }
    return ma > 0 && mb > 0 ? dot / (Math.sqrt(ma) * Math.sqrt(mb)) : 0;
  };
  const simBefore = cos64(
    beforeGoalWire.fabric.tagVectors64['veterinary'],
    beforeGoalWire.fabric.tagVectors64['hydroponics'],
  );
  addCustomEdge({
    scopeKey: visionInnerScope,
    source: canineGoal.id,
    target: gardenGoal.id,
    label: 'sync',
  });
  const afterGoalWire = reconcileScopeSemanticSpace(visionInnerScope, {
    persist: true,
    capabilities: caps,
  });
  const simAfter = cos64(
    afterGoalWire.fabric.tagVectors64['veterinary'],
    afterGoalWire.fabric.tagVectors64['hydroponics'],
  );
  assert.ok(
    simAfter > simBefore,
    `Wiring Goals inside Vision should further distort 64D space (simBefore=${simBefore.toFixed(4)}, simAfter=${simAfter.toFixed(4)})`,
  );

  // 4) Task level inside a Goal: visions:goal:<canineGoal.id> -> plain node graph (NO semantic spacing),
  //    inherits all capabilities and sticky notes connected to the parent Goal.
  const goalTaskScope = `visions:goal:${canineGoal.id}`;
  assert.equal(isSemanticFabricScope(goalTaskScope), false);
  const taskNode = addCustomDomainNode({
    scopeKey: goalTaskScope,
    domainKind: 'task',
    parentId: canineGoal.id,
    title: 'Dispense Morning Kibble',
    x: 420,
    y: 180,
  });
  const taskScopeReconciled = reconcileScopeSemanticSpace(goalTaskScope, {
    persist: true,
    capabilities: caps,
  });
  assert.equal(taskScopeReconciled.fabricEnabled, false, 'Task scope inside Goal must NOT have semantic spacing');
  assert.equal(taskScopeReconciled.ambientCapabilities.length, 0, 'Task scope must NOT spawn ambient semantic capabilities');
  assert.equal(taskScopeReconciled.activeProximityEdges.length, 0, 'Task scope must NOT run proximity auto-connect');
  assert.ok(taskScopeReconciled.inheritedFromParentGoal, 'Task scope must expose inheritedFromParentGoal');
  assert.ok(
    taskScopeReconciled.inheritedFromParentGoal.inheritedCapabilities.some((c: any) => c.slug === 'canine-care'),
    'Tasks inside Goal must inherit capabilities connected to the parent Goal',
  );
  assert.ok(
    taskScopeReconciled.inheritedFromParentGoal.inheritedMemories.some((m: any) => m.id === parentNote.id),
    'Tasks inside Goal must inherit sticky notes connected to the parent Goal',
  );
  assert.equal(taskNode.x, 420, 'Task node keeps plain node-graph coordinates');
  assert.equal(taskNode.y, 180, 'Task node keeps plain node-graph coordinates');
});
