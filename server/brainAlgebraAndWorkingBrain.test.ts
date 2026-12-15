import test, { beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import {
  EPISODIC_RETENTION_DAYS,
  composeBrainDistortions,
  extractSparseDistortionDelta,
  pruneEpisodicHistory,
} from '../shared/brain-definition.mjs';
import { computeSemanticFabricDistortion } from '../shared/semantic-nlp-kernel.mjs';
import {
  addCustomDomainNode,
  addStickyNote,
  computeScopeFabricAndGhostWires,
  createBrain,
  createWorkingBrain,
  ejectWorkingBrain,
  getBrainDefinition,
  getWorkingBrain,
  listWorkingBrainHistory,
  mountBrainIntoWorking,
  promoteWorkingBrainToLongTerm,
  restoreWorkingBrainFromHistory,
  setWorkingBrainAutoMountMode,
  routeWorkingBrainMounts,
  consolidateWorkingBrainToLongTerm,
  jumpWorkingBrainViewport,
  addCustomEdge,
  deleteBrain,
  unmountBrainFromWorking,
  upsertWorkingBrainMask,
  deleteWorkingBrainMask,
} from '../tools/atax-mcp/visual-store.mjs';
import { dispatchDomainSpaceRequest } from './domainSpaceService.ts';

let workingBrainFixtureIndex = 0;
let testWorkingBrainId = '';
beforeEach(() => {
  const created = createWorkingBrain({
    name: `Explicit Test Working Brain ${++workingBrainFixtureIndex}`,
    description: 'Per-test explicit Working Brain fixture',
  });
  testWorkingBrainId = created.workingBrain.id;
});


test('composeBrainDistortions combines (+add) and cancels (-subtract) sparse 64D deltas over shared base space', () => {
  const audioFabric = computeSemanticFabricDistortion(
    [
      { id: 'v-a1', kind: 'vision', title: 'Synth Engine', x: 0, y: 0, domainTags: ['audio', 'dsp'] },
      { id: 'v-a2', kind: 'vision', title: 'MIDI Sequencer', x: 100, y: 20, domainTags: ['midi', 'synthesis'] },
    ],
    [{ source: 'v-a1', target: 'v-a2' }],
  );
  const webFabric = computeSemanticFabricDistortion(
    [
      { id: 'v-w1', kind: 'vision', title: 'Frontend Shell', x: 0, y: 0, domainTags: ['react', 'ui'] },
      { id: 'v-w2', kind: 'vision', title: 'Design System', x: 110, y: 15, domainTags: ['css', 'accessibility'] },
    ],
    [{ source: 'v-w1', target: 'v-w2' }],
  );

  const audioDelta = extractSparseDistortionDelta(audioFabric);
  const webDelta = extractSparseDistortionDelta(webFabric);
  assert.ok(audioDelta.pinnedTagCount > 0, 'audio brain should have sparse pinned tag deltas');
  assert.ok(webDelta.pinnedTagCount > 0, 'web brain should have sparse pinned tag deltas');

  // Add both brains together
  const combined = composeBrainDistortions(null, [
    { brainId: 'b-audio', name: 'Audio', op: 'add', weight: 1.0, distortion: audioDelta },
    { brainId: 'b-web', name: 'Web', op: 'add', weight: 1.0, distortion: webDelta },
  ]) as { pinnedTags: string[]; warpPairs: Array<{ tagA: string; tagB: string; strength: number }> };

  assert.ok(combined.pinnedTags.includes('audio'));
  assert.ok(combined.pinnedTags.includes('react'));
  assert.ok(combined.warpPairs.length >= audioDelta.warpPairs.length);

  // Add audio then subtract audio -> warp pairs cancel out
  const cancelled = composeBrainDistortions(null, [
    { brainId: 'b-audio', name: 'Audio', op: 'add', weight: 1.0, distortion: audioDelta },
    { brainId: 'b-audio-sub', name: 'Audio Sub', op: 'subtract', weight: 1.0, distortion: audioDelta },
  ]) as { pinnedTagCount: number; warpPairs: Array<{ tagA: string; tagB: string; strength: number }> };

  assert.equal(cancelled.warpPairs.length, 0, 'subtracting the same brain should cancel its warp pairs');
  assert.equal(cancelled.pinnedTagCount, 0, 'subtracting the same brain should zero out its sparse deltas');
});

test('Working Brain mount/unmount, composed fabric, promote to long-term, eject to 30-day history, and restore', () => {
  const audioBrain = createBrain({
    name: 'Audio DSP Brain',
    description: 'Spatial audio and DSP memory',
    tags: ['audio', 'dsp'],
  });
  const synthBrain = createBrain({
    name: 'Modular Synth Brain',
    description: 'Eurorack and synthesis',
    tags: ['synth', 'midi'],
  });

  // Add tagged nodes inside audioBrain so it produces a real 64D distortion
  addCustomDomainNode({
    id: 'vision-audio-1',
    scopeKey: audioBrain.scopeKey,
    domainKind: 'vision',
    title: 'DSP Core',
    x: 0,
    y: 0,
    domainTags: ['audio', 'dsp'],
  });
  addStickyNote({
    id: 'note-audio-1',
    scopeKey: audioBrain.scopeKey,
    name: 'Low Latency',
    text: 'Keep buffer under 64 samples',
    x: 90,
    y: 10,
    domainTags: ['realtime', 'dsp'],
  });

  // Singular BrainDefinition
  const audioDef = getBrainDefinition(audioBrain.id);
  assert.ok(audioDef);
  assert.equal(audioDef.schemaVersion, 1);
  assert.equal(audioDef.kind, 'long_term');
  assert.ok(audioDef.distortion.pinnedTagCount > 0);
  assert.equal(audioDef.graph.customNodes.length, 1);
  assert.equal(audioDef.graph.stickyNotes.length, 1);

  // Mount audioBrain (+add) and synthBrain (-subtract) into Working Brain
  mountBrainIntoWorking({ workingBrainId: testWorkingBrainId, brainId: audioBrain.id, op: 'add', weight: 1.0 });
  const wb = mountBrainIntoWorking({ workingBrainId: testWorkingBrainId, brainId: synthBrain.id, op: 'subtract', weight: 0.75 });
  assert.equal(wb.mounts.length, 2);
  assert.equal(wb.mounts[0].op, 'add');
  assert.equal(wb.mounts[1].op, 'subtract');

  // Composed fabric on Working Brain scope reflects mounted audio distortion
  const scopeFabric = computeScopeFabricAndGhostWires(wb.scopeKey);
  assert.ok(scopeFabric.fabric.pinnedTagCount > 0);
  assert.equal(scopeFabric.fabric.composedFromCount, 2);

  // Unmount synthBrain
  const afterUnmount = unmountBrainFromWorking(synthBrain.id, testWorkingBrainId);
  assert.equal(afterUnmount.mounts.length, 1);

  // Promote Working Brain to permanent Long-Term Brain
  const promoted = promoteWorkingBrainToLongTerm({ workingBrainId: testWorkingBrainId, name: 'Promoted Audio Mix' });
  assert.equal(promoted.promoted, true);
  assert.equal(promoted.brain.name, 'Promoted Audio Mix');

  // Eject Working Brain -> archived in 30-day episodic history & fresh Working Brain created
  const ejected = ejectWorkingBrain({ workingBrainId: testWorkingBrainId, archiveName: 'Session 1 Mix' });
  assert.equal(ejected.ejected, true);
  assert.ok(ejected.archived);
  assert.equal(ejected.archived.kind, 'episodic');
  assert.equal(ejected.workingBrain.mounts.length, 0);

  const hist = listWorkingBrainHistory();
  assert.ok(hist.some((h) => h.id === ejected.archived.id));

  // Restore from 30-day episodic history
  const restored = restoreWorkingBrainFromHistory(ejected.archived.id, ejected.workingBrain.id);
  if (restored?.workingBrain?.id) testWorkingBrainId = restored.workingBrain.id;
  assert.ok(restored?.restored);
  assert.equal(restored.workingBrain.name, 'Session 1 Mix');
  assert.equal(restored.workingBrain.mounts.length, 1);
});

test('pruneEpisodicHistory enforces the rolling 30-day retention window', () => {
  const now = Date.parse('2026-12-08T12:00:00.000Z');
  const recent = { id: 'ep-recent', archivedAt: new Date(now - 5 * 86400_000).toISOString() };
  const expired = { id: 'ep-old', archivedAt: new Date(now - (EPISODIC_RETENTION_DAYS + 2) * 86400_000).toISOString() };

  const kept = pruneEpisodicHistory([expired, recent], now, EPISODIC_RETENTION_DAYS);
  assert.equal(kept.length, 1);
  assert.equal(kept[0].id, 'ep-recent');
});

test('REST dispatcher serves Working Brain, mount/eject/promote, history, and singular BrainDefinition', async () => {
  const getRes = await dispatchDomainSpaceRequest(new Request(`http://localhost/api/domain-space/brains/working?workingBrainId=${testWorkingBrainId}`), {});
  assert.equal(getRes?.status, 200);
  const body = getRes?.body as { workingBrain: { id: string } };
  assert.ok(body.workingBrain.id);

  const defRes = await dispatchDomainSpaceRequest(
    new Request('http://localhost/api/domain-space/brains/brain-default/definition'),
    {},
  );
  assert.equal(defRes?.status, 200);
  const defBody = defRes?.body as { definition: { schemaVersion: number; kind: string } };
  assert.equal(defBody.definition.schemaVersion, 1);
  assert.equal(defBody.definition.kind, 'long_term');
});

test('Semantic Zone Masks amplify, mute, and invert 64D distortions selectively by semantic zone', () => {
  const audioFabric = computeSemanticFabricDistortion(
    [
      { id: 'm-a1', kind: 'vision', title: 'Synth Core', x: 0, y: 0, domainTags: ['audio', 'dsp'] },
      { id: 'm-a2', kind: 'vision', title: 'Filter Bank', x: 95, y: 15, domainTags: ['synthesis', 'dsp'] },
    ],
    [{ source: 'm-a1', target: 'm-a2' }],
  );
  const audioDelta = extractSparseDistortionDelta(audioFabric);

  const norm = (v: number[] | undefined) =>
    v ? Math.sqrt(v.reduce((acc, x) => acc + x * x, 0)) : 0;

  const unmasked = composeBrainDistortions(null, [
    { brainId: 'b-a', name: 'Audio', op: 'add', weight: 1.0, distortion: audioDelta },
  ]) as { tagDeltas64: Record<string, number[]> };

  const muted = composeBrainDistortions(
    null,
    [{ brainId: 'b-a', name: 'Audio', op: 'add', weight: 1.0, distortion: audioDelta }],
    [{ id: 'm-mute', name: 'Mute Audio', anchorTags: ['audio', 'dsp', 'synthesis'], intensity: 0.0, radius: 0.45, invert: false, targetBrainId: null, enabled: true, createdAt: '', updatedAt: '' }],
  ) as { tagDeltas64: Record<string, number[]> };

  const boosted = composeBrainDistortions(
    null,
    [{ brainId: 'b-a', name: 'Audio', op: 'add', weight: 1.0, distortion: audioDelta }],
    [{ id: 'm-boost', name: 'Boost Audio', anchorTags: ['audio'], intensity: 2.2, radius: 0.45, invert: false, targetBrainId: null, enabled: true, createdAt: '', updatedAt: '' }],
  ) as { tagDeltas64: Record<string, number[]> };

  assert.ok(norm(unmasked.tagDeltas64.audio) > 0, 'unmasked audio delta should be non-zero');
  assert.equal(norm(muted.tagDeltas64.audio), 0, '0.0x mask should mute audio distortion completely');
  assert.ok(norm(boosted.tagDeltas64.audio) > norm(unmasked.tagDeltas64.audio), '2.2x mask should amplify audio distortion');
});

test('Working Brain masks persist via REST/store, carry into promoted Long-Term Brains, and survive eject/restore', async () => {
  const created = upsertWorkingBrainMask({
    workingBrainId: testWorkingBrainId,
    name: 'Focus DSP',
    anchorTags: ['audio', 'dsp'],
    intensity: 1.85,
    radius: 0.5,
    invert: false,
  });
  assert.equal(created.mask.name, 'Focus DSP');
  assert.equal(created.mask.intensity, 1.85);
  assert.equal(created.workingBrain.masks.length, 1);

  // Promote -> masks saved onto permanent Long-Term Brain definition
  const promoted = promoteWorkingBrainToLongTerm({ workingBrainId: testWorkingBrainId, name: 'Masked Audio Preset' });
  assert.equal(promoted.definition.masks.length, 1);
  assert.equal(promoted.definition.masks[0].name, 'Focus DSP');

  // Eject & Restore -> masks preserved across 30-day episodic history
  const ejected = ejectWorkingBrain({ workingBrainId: testWorkingBrainId, archiveName: 'Masked Session' });
  assert.equal(ejected.workingBrain.masks.length, 0);
  const restored = restoreWorkingBrainFromHistory(ejected.archived.id, ejected.workingBrain.id);
  if (restored?.workingBrain?.id) testWorkingBrainId = restored.workingBrain.id;
  assert.equal(restored?.workingBrain.masks.length, 1);
  assert.equal(restored?.workingBrain.masks[0].intensity, 1.85);

  // REST upsert & delete mask
  const postRes = await dispatchDomainSpaceRequest(
    new Request('http://localhost/api/domain-space/brains/working/masks', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ workingBrainId: testWorkingBrainId, name: 'Mute UI', anchorTags: ['css', 'ui'], intensity: 0.0, radius: 0.4 }),
    }),
    {},
  );
  assert.equal(postRes?.status, 200);
  const maskId = (postRes?.body as { mask: { id: string } }).mask.id;

  const delRes = await dispatchDomainSpaceRequest(
    new Request(`http://localhost/api/domain-space/brains/working/masks/${encodeURIComponent(maskId)}?workingBrainId=${encodeURIComponent(testWorkingBrainId)}`, {
      method: 'DELETE',
    }),
    {},
  );
  assert.equal(delRes?.status, 200);
  assert.equal(deleteWorkingBrainMask(maskId, testWorkingBrainId), null);
});

test('Cortex context-push engine matches task signals to Long-Term Brains and injects _cortex + workflow hints', async () => {
  const { withPreemptiveGuidance } = (await import('../tools/atax-mcp/preemptive-guidance.mjs')) as unknown as { withPreemptiveGuidance: (...a: any[]) => any };
  const wrapped = withPreemptiveGuidance(
    'atax_github_pull_request_create',
    { repository: 'dinilmusick/ATAX', title: 'Audio DSP synth filter update' },
    { operation: 'pull_request_create', repository: 'dinilmusick/ATAX', number: 1923 },
    {
      cortexState: {
        workingBrain: { id: 'wb-1', name: 'Working Brain', scopeKey: 'visions:working:wb-1', mounts: [], masks: [], distortion: { pinnedTagCount: 0, pinnedTags: [] } },
        brains: [
          { id: 'brain-audio', name: 'Audio DSP Brain', description: 'Synth and filter architecture', tags: ['audio', 'dsp', 'synth'] },
          { id: 'brain-web', name: 'Web UI Brain', description: 'React layouts', tags: ['react', 'css'] },
        ],
        episodicHistoryCount: 2,
      },
    },
  );
  assert.equal(wrapped._guidance.modality, 'pr_functional_verification');
  assert.ok(wrapped._cortex, '_cortex should be pushed for task-relevant operations with a selected Working Brain');
  assert.equal(wrapped._cortex.availableWorkingBrains, undefined, 'ordinary responses must not repeat the full Working Brain catalogue');
  assert.equal(wrapped._cortex.availableLongTermBrains, undefined, 'ordinary responses must not repeat the full Long-Term Brain catalogue');
  assert.equal(wrapped._cortex.recommendedBrainsToMount[0].brainId, 'brain-audio');
  assert.equal(wrapped._cortex.recommendedBrainsToMount[0].suggestedCall.operation, 'atax_visual_brain_working_mount');
  assert.ok(wrapped._cortex.workflowHints.some((h: string) => h.includes('atax_compute_pr_verify')));
});

test('64D Auto-Mount Brain Router: resonance auto-mount, guardrail trigger, attention decay, pinned protection, rule conflicts, consolidation & REST routes', async () => {
  const ejectedFresh = ejectWorkingBrain({ workingBrainId: testWorkingBrainId, skipArchive: true });
  testWorkingBrainId = ejectedFresh.workingBrain.id;
  setWorkingBrainAutoMountMode('auto', testWorkingBrainId);

  const devopsBrain = createBrain({
    name: 'DevOps Infra Brain',
    tags: ['kubernetes', 'docker', 'terraform'],
  });
  const guardrailBrain = createBrain({
    name: 'Production Safety Guardrail',
    tags: ['production', 'deploy', 'security'],
    isGuardrail: true,
  });
  const botanyBrain = createBrain({
    name: 'Botany Orchids Brain',
    tags: ['botany', 'orchids', 'greenhouse'],
  });
  const pinnedBrain = createBrain({
    name: 'Pinned Personal Style Brain',
    tags: ['typography', 'minimalism'],
  });

  // Add reusable Vision, Sticky Note, Node Flow, and overlapping rule_set notes on Long-Term Brains
  const devopsVision = addCustomDomainNode({
    scopeKey: devopsBrain.scopeKey,
    domainKind: 'vision',
    title: 'Zero-Downtime K8s Rollout',
    domainTags: ['kubernetes', 'deploy'],
    x: 0,
    y: 0,
  });
  const devopsNote = addStickyNote({
    scopeKey: devopsBrain.scopeKey,
    noteType: 'rule_set',
    name: 'DevOps Deploy Rules',
    text: '1. Run rolling canary',
    rules: ['Run rolling canary'],
    domainTags: ['deploy'],
    x: 0,
    y: 0,
  });
  addCustomEdge({
    scopeKey: devopsBrain.scopeKey,
    source: devopsNote.id,
    target: devopsVision.id,
    label: 'rule_flow',
  });
  addStickyNote({
    scopeKey: guardrailBrain.scopeKey,
    noteType: 'rule_set',
    name: 'Prod Safety Rules',
    text: '1. Require approval before prod deploy',
    rules: ['Require approval before prod deploy'],
    domainTags: ['deploy'],
    x: 0,
    y: 0,
  });

  try {
    // Pin one Brain manually so we can verify manual mounts are NEVER auto-evicted
    mountBrainIntoWorking({ workingBrainId: testWorkingBrainId, brainId: pinnedBrain.id, op: 'add', weight: 1.0 });

    // 1. Route against Kubernetes + Deploy signal -> auto-mounts DevOps + Production Guardrail, NOT Botany
    const r1 = routeWorkingBrainMounts(
      { tags: ['kubernetes', 'deploy'], overrideSignalOnly: true },
      { workingBrainId: testWorkingBrainId, persist: true },
    );
    assert.ok(
      r1.autoMounted.some((m: any) => m.brainId === devopsBrain.id),
      'DevOps Brain should auto-mount by 64D resonance',
    );
    assert.ok(
      r1.autoMounted.some((m: any) => m.brainId === guardrailBrain.id && m.isGuardrail === true),
      'Guardrail Brain should auto-mount at lower threshold',
    );
    assert.ok(
      !r1.workingBrain.mounts.some((m: any) => m.brainId === botanyBrain.id),
      'Unrelated Botany Brain should NOT auto-mount',
    );
    assert.ok(
      r1.ruleConflicts.some((c: any) => c.tag === 'deploy' && c.contenders.length >= 2),
      'Overlapping rule sets on "deploy" should be flagged in ruleConflicts',
    );

    // 2. Shift focus away to Botany across 3 turns -> DevOps & Guardrail decay and auto-unmount, Botany mounts, Pinned stays!
    let rShift: any = null;
    for (let turn = 0; turn < 3; turn += 1) {
      rShift = routeWorkingBrainMounts(
        { tags: ['botany', 'orchids', 'greenhouse'], overrideSignalOnly: true },
        { workingBrainId: testWorkingBrainId, persist: true, decayTurns: 3 },
      );
    }
    const mountedIdsAfterShift = new Set((rShift.workingBrain.mounts || []).map((m: any) => m.brainId));
    assert.ok(mountedIdsAfterShift.has(botanyBrain.id), 'Botany Brain should auto-mount after topic shift');
    assert.ok(mountedIdsAfterShift.has(pinnedBrain.id), 'Manually pinned Brain must NEVER be auto-evicted');
    assert.ok(!mountedIdsAfterShift.has(devopsBrain.id), 'Stale auto-mounted DevOps Brain should decay & unmount');

    // 2b. Verify lazy-mounting a Long-Term Brain exposes its reusable Visions, Sticky Notes & Node Flows
    // via focal viewport navigation (without copying nodes) and cleanly removes them when unmounted!
    mountBrainIntoWorking({ workingBrainId: testWorkingBrainId, brainId: devopsBrain.id, op: 'add', weight: 1.0 });
    const jumpToDevopsVision = jumpWorkingBrainViewport({ query: 'Zero-Downtime K8s Rollout' }, { workingBrainId: testWorkingBrainId, persist: false });
    assert.equal(
      jumpToDevopsVision.viewport.focus?.title,
      'Zero-Downtime K8s Rollout',
      'Mounting a Long-Term Brain should make its reusable Visions reachable via focal viewport',
    );
    const hasDevopsRuleNeighbor =
      (jumpToDevopsVision.viewport.neighbors || []).some((n: any) => n.title === 'DevOps Deploy Rules') ||
      (jumpToDevopsVision.viewport.localGuardrails || []).some((g: any) => g.title === 'DevOps Deploy Rules');
    assert.ok(
      hasDevopsRuleNeighbor,
      'Mounting a Long-Term Brain should expose its connected Sticky Notes / Rule Sets in the focal viewport neighborhood',
    );
    // Unmounting cleanly removes the mounted preset items from the focal viewport catalog
    unmountBrainFromWorking(devopsBrain.id, testWorkingBrainId);
    const afterUnmountJump = jumpWorkingBrainViewport({ query: 'Zero-Downtime K8s Rollout' }, { workingBrainId: testWorkingBrainId, persist: false });
    assert.notEqual(
      afterUnmountJump.viewport?.focus?.title,
      'Zero-Downtime K8s Rollout',
      'Unmounting a Long-Term Brain should cleanly remove its Visions from the Working Brain viewport',
    );
    const wbAfterUnmount = getWorkingBrain(testWorkingBrainId);
    assert.ok(
      (wbAfterUnmount.mounts || []).some((m: any) => m.brainId === botanyBrain.id),
      'Other mounted Long-Term Brain presets remain mounted on the Working Brain',
    );

    // 3. Primary Lifecycle: save useful Working Brain as a NEW reusable Long-Term Brain preset, then access it for future similar work
    const wb = getWorkingBrain(testWorkingBrainId);
    const newMem = addStickyNote({
      scopeKey: wb.scopeKey,
      noteType: 'memory',
      name: 'Orchid Humidity Rule',
      text: 'Maintain 65% relative humidity for Phalaenopsis orchids',
      domainTags: ['orchids', 'humidity'],
      x: 100,
      y: 100,
    });
    addCustomEdge({
      scopeKey: wb.scopeKey,
      source: newMem.id,
      target: 'vision-orchid-demo',
      label: 'context',
    });

    const savedPreset = promoteWorkingBrainToLongTerm({
      workingBrainId: testWorkingBrainId,
      name: 'Orchid Greenhouse Preset',
      description: 'Reusable preset saved from orchid greenhouse work session',
      tags: ['orchids', 'humidity', 'greenhouse'],
    });
    assert.equal(savedPreset.promoted, true);
    assert.ok(savedPreset.brain.id !== botanyBrain.id, 'Saving Working Brain creates a distinct reusable Long-Term Brain preset');
    try {
      // Explicit targetBrainId is required when updating an existing preset (no silent fallback to a single default Brain)
      assert.throws(
        () => consolidateWorkingBrainToLongTerm('', { workingBrainId: testWorkingBrainId }),
        /explicit targetBrainId is required/i,
      );
    } finally {
      deleteBrain(savedPreset.brain.id);
    }

    const preview = consolidateWorkingBrainToLongTerm(botanyBrain.id, { dryRun: true, workingBrainId: testWorkingBrainId });
    assert.equal(preview.dryRun, true);
    assert.equal(preview.consolidated, false);
    assert.ok(preview.diff.newMemoriesCount >= 1);
    assert.ok(preview.diff.newVoluntaryWiresCount >= 1);

    const applied = consolidateWorkingBrainToLongTerm(botanyBrain.id, { dryRun: false, workingBrainId: testWorkingBrainId });
    assert.equal(applied.consolidated, true);
    assert.ok(applied.updatedTargetBrain.stickyNoteCount >= 1);
    assert.ok((applied.updatedTargetBrain.tags || []).includes('humidity'));

    // 4. REST dispatcher endpoints for /brains/working/route and /brains/working/consolidate
    const restRoute = await dispatchDomainSpaceRequest(
      new Request('http://localhost/api/domain-space/brains/working/route', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ workingBrainId: testWorkingBrainId, autoMountMode: 'suggest', tags: ['kubernetes'], dryRun: true }),
      }),
      {},
    );
    assert.equal(restRoute?.status, 200);
    assert.equal((restRoute?.body as any)?.mode, 'suggest');

    const restConsolidate = await dispatchDomainSpaceRequest(
      new Request('http://localhost/api/domain-space/brains/working/consolidate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ workingBrainId: testWorkingBrainId, targetBrainId: botanyBrain.id, dryRun: true }),
      }),
      {},
    );
    assert.equal(restConsolidate?.status, 200);
    assert.equal((restConsolidate?.body as any)?.dryRun, true);
  } finally {
    setWorkingBrainAutoMountMode('auto', testWorkingBrainId);
    ejectWorkingBrain({ workingBrainId: testWorkingBrainId, skipArchive: true });
    deleteBrain(devopsBrain.id);
    deleteBrain(guardrailBrain.id);
    deleteBrain(botanyBrain.id);
    deleteBrain(pinnedBrain.id);
  }
});


test('MCP bootstrap and discovery guidance stays context-light until a Working Brain is selected', async () => {
  const { withPreemptiveGuidance } = (await import('../tools/atax-mcp/preemptive-guidance.mjs')) as unknown as { withPreemptiveGuidance: (...a: any[]) => any };
  const unselectedState = {
    workingBrain: null,
    workingBrains: [{ id: 'wb-a', name: 'Workspace A' }, { id: 'wb-b', name: 'Workspace B' }],
    brains: [{ id: 'brain-a', name: 'Unrelated Brain', tags: ['unrelated'] }],
    workingBrainSelectionRequired: true,
  };

  const options = withPreemptiveGuidance(
    'atax_session_brain_options', {}, { options: [{ id: 'wb-a', name: 'Workspace A' }] },
    { cortexState: unselectedState },
  );
  assert.equal(options._cortex, null, 'the explicit options response is the only place the catalogue should be returned');
  assert.equal(options._guidance.modality, 'workspace_selection');
  assert.deepEqual(options._guidance.recommendedNextCalls, [], 'options guidance must not trigger unrelated viewport hydration');

  const selection = withPreemptiveGuidance(
    'atax_session_brain_select', { working_brain_id: 'wb-a' }, { selected: true },
    { cortexState: { ...unselectedState, workingBrain: { id: 'wb-a', name: 'Workspace A', scopeKey: 'visions:working:wb-a', mounts: [], masks: [] } } },
  );
  assert.equal(selection._cortex, null, 'selection confirms binding but does not hydrate Brain context');
  assert.equal(selection._guidance.modality, 'conversation');
  assert.deepEqual(selection._guidance.recommendedNextCalls, [], 'selection must not automatically inspect the viewport');

  const unselectedCall = withPreemptiveGuidance(
    'atax_visual_brain_viewport_get', {}, {}, { cortexState: unselectedState },
  );
  assert.equal(unselectedCall._cortex, null, 'unselected sessions must not receive Brain catalogue/context pushes');
  assert.equal(unselectedCall._guidance.modality, 'workspace_selection');
  assert.equal(unselectedCall._guidance.recommendedNextCalls[0].tool, 'atax_session_brain_options');
});
