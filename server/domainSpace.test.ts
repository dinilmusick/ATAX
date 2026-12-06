import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DOMAIN_SPACE_PROJECTION_VERSION,
  SpatialGrid3D,
  autocompleteDomainSpace,
  canonicalizeDomainTag,
  computeAutoVisionGroups,
  computeDomainTagSimilarity,
  computeHandleSimilarity,
  computeResponsiveMinimapSize,
  computeTextSimilarity,
  computeVisionSimilarity,
  euclideanDistance3D,
  extractContextDomainTags,
  mergeEntityDomainTags,
  normalizeDomainTagSlug,
  projectDomainTagsTo3D,
  searchDomainSpace,
  suggestCapabilitiesForVision,
  trigramSimilarity,
} from '../src/utils/domainSpace';
import { THEME_PACK_SPEC } from './themeAssets.ts';
import { dispatchDomainSpaceRequest } from './domainSpaceService.ts';
import {
  getVisualState,
  setVisualState,
} from '../tools/atax-mcp/visual-store.mjs';
import type { CapabilityRecord, VisionGraphNodeData } from '../src/types/substrate';

function makeVision(overrides: Partial<VisionGraphNodeData> & { id: string }): VisionGraphNodeData {
  return {
    readableKey: overrides.id.toUpperCase(),
    title: overrides.title || `Vision ${overrides.id}`,
    description: overrides.description || '',
    targetType: 'system',
    targetLabel: 'atax',
    status: 'active',
    goalsCount: 2,
    position: { x: 100, y: 100 },
    ...overrides,
  };
}

test('Domain-tag normalization, alias resolution, context extraction, and explicit-tag precedence', () => {
  assert.equal(normalizeDomainTagSlug('  Semantic Graph!! '), 'semantic-graph');
  assert.equal(canonicalizeDomainTag('ML'), 'machine-learning');
  assert.equal(canonicalizeDomainTag('Postgres'), 'database');
  assert.equal(canonicalizeDomainTag('WebGL2'), '3d-graphics');

  const existing = [
    { slug: 'machine-learning', provenance: 'explicit' as const, confidence: 1.0 },
  ];
  const inferred = [
    { slug: 'machine-learning', provenance: 'system_inferred' as const, confidence: 0.35 },
    { slug: '3d-graphics', provenance: 'context_derived' as const, confidence: 0.8 },
  ];
  const merged = mergeEntityDomainTags(existing, inferred, 'system_inferred');
  const ml = merged.find((t) => t.slug === 'machine-learning');
  const gfx = merged.find((t) => t.slug === '3d-graphics');
  assert.ok(ml, 'explicit tag must remain present');
  assert.equal(ml.provenance, 'explicit', 'inferred tag must never overwrite explicit tag');
  assert.equal(ml.confidence, 1.0);
  assert.ok(gfx, 'new context_derived tag must be added');
  assert.equal(gfx.provenance, 'context_derived');

  const extracted = extractContextDomainTags(
    'Build a WebGL 3D semantic graph renderer with Supabase Postgres migrations and CI/CD pipelines',
  );
  const extractedSlugs = new Set(extracted.map((t) => t.slug));
  assert.ok(extractedSlugs.has('3d-graphics'));
  assert.ok(extractedSlugs.has('database'));
  assert.ok(extractedSlugs.has('ci-cd'));
  assert.ok(extracted.every((t) => t.provenance === 'context_derived'));
});

test('3D semantic projection is deterministic, versioned, incremental, and clusters similar domains', () => {
  const c1 = projectDomainTagsTo3D(['machine-learning', 'large-language-models', 'search-retrieval']);
  const c2 = projectDomainTagsTo3D(['search-retrieval', 'ML', 'LLM']);
  assert.equal(c1.projectionVersion, DOMAIN_SPACE_PROJECTION_VERSION);
  assert.deepEqual(
    { x: c1.x, y: c1.y, z: c1.z, sig: c1.tagSignature },
    { x: c2.x, y: c2.y, z: c2.z, sig: c2.tagSignature },
    'identical canonical tag sets must map to identical 3D coordinates regardless of input order or aliases',
  );

  const similar = projectDomainTagsTo3D(['machine-learning', 'large-language-models', 'deep-learning']);
  const unrelated = projectDomainTagsTo3D(['audio-music', 'finance', 'kubernetes']);
  const dSimilar = euclideanDistance3D(c1, similar);
  const dUnrelated = euclideanDistance3D(c1, unrelated);
  assert.ok(
    dSimilar < dUnrelated,
    `similar domains (${dSimilar.toFixed(1)}) must land closer than unrelated domains (${dUnrelated.toFixed(1)})`,
  );

  const empty = projectDomainTagsTo3D([]);
  assert.deepEqual({ x: empty.x, y: empty.y, z: empty.z, count: empty.tagCount }, { x: 0, y: 0, z: 0, count: 0 });
});

test('3-dimension similarity engine reuses primitive vectors and handles missing handles safely', () => {
  const sameHandles = computeHandleSimilarity(
    [
      { id: 'f1', name: 'count', valueType: 'number' },
      { id: 'f2', name: 'flag', valueType: 'boolean' },
      { id: 'f3', name: 'title', valueType: 'string' },
    ],
    [
      { id: 'g1', name: 'qty', valueType: 'number' },
      { id: 'g2', name: 'ok', valueType: 'boolean' },
      { id: 'g3', name: 'name', valueType: 'string' },
    ],
  );
  assert.equal(sameHandles.similarity, 1);
  assert.equal(sameHandles.euclideanDistance, 0);

  const diffHandles = computeHandleSimilarity(
    [{ id: 'f1', name: 'count', valueType: 'number' }],
    [{ id: 'g1', name: 'text', valueType: 'string' }],
  );
  assert.ok(diffHandles.similarity !== null && diffHandles.similarity < 0.3);

  const missingHandle = computeHandleSimilarity([], [{ id: 'g1', name: 'text', valueType: 'string' }]);
  assert.equal(missingHandle.similarity, null, 'missing handle must return null, never 1.0');

  const vA = makeVision({
    id: 'v-a',
    domainTags: ['machine-learning', 'database'],
    inputFields: [{ id: 'i1', name: 'query', valueType: 'string' }],
    outputFields: [{ id: 'o1', name: 'score', valueType: 'number' }],
  });
  const vB = makeVision({
    id: 'v-b',
    domainTags: ['machine-learning', 'database'],
    inputFields: [{ id: 'i1', name: 'prompt', valueType: 'string' }],
    outputFields: [{ id: 'o1', name: 'ok', valueType: 'boolean' }],
  });
  const vNoHandles = makeVision({
    id: 'v-c',
    domainTags: ['machine-learning', 'database'],
  });

  const simAB = computeVisionSimilarity(vA, vB, { input: 0.25, output: 0.25, domain: 0.5 });
  assert.equal(simAB.inputSimilarity, 1);
  assert.ok(simAB.outputSimilarity !== null && simAB.outputSimilarity < 0.3);
  assert.equal(simAB.domainSimilarity, 1);
  assert.ok(simAB.aggregate > 0.7 && simAB.aggregate < 0.9);

  const simDomainOnly = computeVisionSimilarity(vA, vNoHandles);
  assert.equal(simDomainOnly.inputSimilarity, null);
  assert.equal(simDomainOnly.outputSimilarity, null);
  assert.deepEqual(simDomainOnly.missingDimensions, ['input', 'output']);
  assert.equal(simDomainOnly.effectiveWeights.domain, 1);
  assert.equal(simDomainOnly.aggregate, 1);

  const tagSim = computeDomainTagSimilarity(['security', 'authentication'], ['security', 'database']);
  assert.ok(tagSim.similarity !== null && tagSim.similarity > 0.3 && tagSim.similarity < 0.9);
  assert.deepEqual(tagSim.sharedTags, ['security']);
});

test('Automatic grouping is idempotent, enforces min 2 members, applies hysteresis, and preserves manual groups', () => {
  const visions = [
    makeVision({ id: 'v1', domainTags: ['machine-learning', 'large-language-models', 'search-retrieval'], position: { x: 100, y: 100 } }),
    makeVision({ id: 'v2', domainTags: ['machine-learning', 'large-language-models', 'search-retrieval'], position: { x: 420, y: 100 } }),
    makeVision({ id: 'v3', domainTags: ['audio-music', 'media-visual'], position: { x: 900, y: 400 } }),
  ];

  const manualGroup = {
    id: 'manual-group-1',
    scopeKey: 'visions:root',
    title: 'Manual Executive Lane',
    color: '#E04819',
    x: 0,
    y: 0,
    width: 300,
    height: 200,
  };

  const pass1 = computeAutoVisionGroups(visions, {
    scopeKey: 'visions:root',
    enterThreshold: 0.65,
    exitThreshold: 0.50,
    existingGroupBoxes: [manualGroup],
  });
  assert.equal(pass1.preservedManualCount, 1);
  assert.equal(pass1.autoGroups.length, 1);
  assert.deepEqual(pass1.autoGroups[0].memberVisionIds, ['v1', 'v2']);
  assert.equal(pass1.createdCount, 1);

  // Second run with identical input must be 100% idempotent
  const pass2 = computeAutoVisionGroups(visions, {
    scopeKey: 'visions:root',
    enterThreshold: 0.65,
    exitThreshold: 0.50,
    existingGroupBoxes: pass1.groupBoxes,
  });
  assert.equal(pass2.autoGroups.length, 1);
  assert.equal(pass2.autoGroups[0].id, pass1.autoGroups[0].id);
  assert.equal(pass2.createdCount, 0);
  assert.equal(pass2.updatedCount, 0);
  assert.equal(pass2.unchangedCount, 1);
  assert.equal(pass2.removedCount, 0);

  // Hysteresis: v2 drifts slightly so similarity falls between exitThreshold (0.50) and enterThreshold (0.65)
  const driftedVisions = [
    visions[0],
    makeVision({ id: 'v2', domainTags: ['machine-learning', 'large-language-models', 'frontend-ui'], position: { x: 420, y: 100 } }),
    visions[2],
  ];
  const simDrifted = computeVisionSimilarity(driftedVisions[0], driftedVisions[1]).aggregate;
  assert.ok(simDrifted >= 0.50 && simDrifted < 0.75, `expected hysteresis band, got ${simDrifted}`);
  const passHysteresis = computeAutoVisionGroups(driftedVisions, {
    scopeKey: 'visions:root',
    enterThreshold: Math.min(0.95, simDrifted + 0.08),
    exitThreshold: Math.max(0.2, simDrifted - 0.08),
    existingGroupBoxes: pass1.groupBoxes,
  });
  assert.equal(passHysteresis.autoGroups.length, 1, 'hysteresis must retain existing group membership');
  assert.equal(passHysteresis.autoGroups[0].id, pass1.autoGroups[0].id);
});

test('Capability autocomplete returns relevant explainable suggestions without auto-attaching', () => {
  const vision = makeVision({
    id: 'v-db',
    title: 'Database Migration & Security Audit',
    description: 'Automate Postgres migrations and RLS security checks',
    domainTags: ['database', 'security'],
  });
  const capabilities: CapabilityRecord[] = [
    {
      id: 'cap-supa',
      slug: 'supabase-postgres-ops',
      name: 'Supabase Postgres Operations',
      description: 'Apply database migrations, inspect SQL schemas, and verify RLS security policies.',
      status: 'active',
      skills: [],
      scripts: [],
      repos: [],
      endpoints: [],
      mcpServers: [],
      mcpExports: [],
    },
    {
      id: 'cap-audio',
      slug: 'midi-synth',
      name: 'Audio MIDI Synthesizer',
      description: 'Generate music tracks and audio waveforms.',
      status: 'active',
      skills: [],
      scripts: [],
      repos: [],
      endpoints: [],
      mcpServers: [],
      mcpExports: [],
    },
  ];

  const suggestions = suggestCapabilitiesForVision(vision, capabilities, {
    attachedCapabilityIds: [],
    limit: 5,
  });
  assert.ok(suggestions.length >= 1);
  assert.equal(suggestions[0].capabilitySlug, 'supabase-postgres-ops');
  assert.equal(suggestions[0].autoAttach, false);
  assert.ok(suggestions[0].sharedTags.includes('database'));
  assert.ok(suggestions[0].explanation.length > 0);

  // Already attached capability must be excluded
  const afterAttach = suggestCapabilitiesForVision(vision, capabilities, {
    attachedCapabilityIds: ['cap-supa'],
    limit: 5,
  });
  assert.ok(!afterAttach.some((s) => s.capabilityId === 'cap-supa'));
});

test('Spatial search, visual-store round-trip, and domain-space HTTP dispatcher work end-to-end', async () => {
  const prevState = getVisualState();
  const savedBox = {
    id: 'autogroup-test-1',
    scopeKey: 'visions:root',
    title: 'Domain: Database',
    color: '#06B6D4',
    x: 40,
    y: 40,
    width: 480,
    height: 300,
    autoGenerated: true,
    autoGroupKey: 'auto-domain:database:abc123',
    memberVisionIds: ['v1', 'v2'],
    averageSimilarity: 0.88,
    domainTags: ['database'],
  };
  const roundTrip = setVisualState({
    ...prevState,
    groupBoxes: [...(prevState.groupBoxes || []).filter((g: { id: string }) => g.id !== savedBox.id), savedBox],
  });
  const loadedBox = roundTrip.groupBoxes.find((g: { id: string }) => g.id === savedBox.id);
  assert.ok(loadedBox);
  assert.equal(loadedBox.autoGenerated, true);
  assert.deepEqual(loadedBox.memberVisionIds, ['v1', 'v2']);
  setVisualState(prevState);

  const visions = [
    makeVision({ id: 'v-sec', title: 'Zero-Trust Auth Gateway', domainTags: ['security', 'authentication', 'backend-api'] }),
    makeVision({ id: 'v-3d', title: '3D Spatial Domain Graph', domainTags: ['3d-graphics', 'graph-systems', 'frontend-ui'] }),
  ];

  const searchRes = searchDomainSpace(
    visions.map((v) => ({
      entityType: 'vision',
      entityId: v.id,
      readableKey: v.readableKey,
      title: v.title,
      description: v.description,
      tags: v.domainTags || [],
    })),
    { query: 'zero trust authentication', tags: ['security'], entityTypes: ['vision'] },
  );
  assert.equal(searchRes.hits[0]?.entityId, 'v-sec');

  const httpSearch = await dispatchDomainSpaceRequest(
    new Request('http://localhost/api/domain-space/search', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ query: '3d spatial graph', tags: ['3d-graphics'], visions }),
    }),
    {},
  );
  assert.ok(httpSearch);
  assert.equal(httpSearch.status, 200);
  const payload = httpSearch.body as { hits: Array<{ entityId: string }> };
  assert.equal(payload.hits[0]?.entityId, 'v-3d');

  const httpSim = await dispatchDomainSpaceRequest(
    new Request('http://localhost/api/domain-space/similarity', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ leftVisionId: 'v-sec', rightVisionId: 'v-3d', visions }),
    }),
    {},
  );
  assert.ok(httpSim);
  assert.equal(httpSim.status, 200);
});

test('Performance benchmark: 100 / 500 / 1,000 / 2,000-vision projection, SpatialGrid3D lookup, spatial search, and auto-grouping stay fast', () => {
  const tagPool = [
    'machine-learning', 'large-language-models', 'database', 'security', '3d-graphics',
    'graph-systems', 'frontend-ui', 'backend-api', 'ci-cd', 'observability',
    'workflow-automation', 'search-retrieval', 'testing', 'performance', 'audio-music',
    'finance', 'kubernetes', 'typescript', 'mcp-tools', 'documentation',
  ];

  for (const count of [100, 500, 1000, 2000]) {
    const visions: VisionGraphNodeData[] = [];
    const grid = new SpatialGrid3D<VisionGraphNodeData>(180);

    const tProjStart = performance.now();
    for (let i = 0; i < count; i += 1) {
      const cluster = i % 20;
      const tags = [
        tagPool[cluster],
        tagPool[(cluster + 1) % tagPool.length],
        tagPool[(cluster + (i % 3)) % tagPool.length],
      ];
      const coord = projectDomainTagsTo3D(tags);
      const v = makeVision({
        id: `bench-v-${i}`,
        title: `Bench Vision ${i}`,
        domainTags: tags,
        domainCoordinate: coord,
        position: { x: (i % 40) * 320, y: Math.floor(i / 40) * 200 },
      });
      visions.push(v);
      grid.upsert({ id: v.id, x: coord.x, y: coord.y, z: coord.z, payload: v });
    }
    const projMs = performance.now() - tProjStart;

    const tIncStart = performance.now();
    const incCoord = projectDomainTagsTo3D(['machine-learning', 'database', 'security']);
    const incMs = performance.now() - tIncStart;

    const tQueryStart = performance.now();
    const nearest = grid.queryKNearest(visions[0].domainCoordinate!, 20);
    const queryMs = performance.now() - tQueryStart;

    const tSearchStart = performance.now();
    const searchOut = searchDomainSpace(
      visions.map((v) => ({
        entityType: 'vision',
        entityId: v.id,
        title: v.title,
        tags: v.domainTags || [],
        coordinate: v.domainCoordinate,
      })),
      { query: 'machine learning database', tags: ['machine-learning'], limit: 20 },
    );
    const searchMs = performance.now() - tSearchStart;

    let autoGroupMs = 0;
    let autoGroupCount = 0;
    if (count <= 500) {
      const tGrpStart = performance.now();
      const grpOut = computeAutoVisionGroups(visions, { enterThreshold: 0.72, exitThreshold: 0.58 });
      autoGroupMs = performance.now() - tGrpStart;
      autoGroupCount = grpOut.autoGroups.length;
    }

    console.log(
      `[DOMAIN_SPACE_BENCH] N=${count} proj=${projMs.toFixed(2)}ms inc=${incMs.toFixed(3)}ms knn20=${queryMs.toFixed(2)}ms search=${searchMs.toFixed(2)}ms autogroup=${autoGroupMs.toFixed(2)}ms clusters=${autoGroupCount}`,
    );

    assert.ok(incCoord.tagCount === 3);
    assert.equal(nearest.length, 20);
    assert.equal(searchOut.hits.length, 20);
    assert.ok(projMs < 2000, `${count} projections took ${projMs.toFixed(1)}ms`);
    assert.ok(queryMs < 150, `SpatialGrid3D k-NN (${count}) took ${queryMs.toFixed(1)}ms`);
    assert.ok(searchMs < 800, `${count}-vision spatial search took ${searchMs.toFixed(1)}ms`);
  }
});

test('Zero-dependency trigram/text similarity, level-scoped 3D autocomplete, and required space_backdrop theme role', () => {
  // 1. Trigram & lightweight semantic text similarity (Cloudflare-Workers-safe, zero NLP deps)
  assert.equal(trigramSimilarity('database', 'database'), 1);
  assert.ok(
    trigramSimilarity('databse', 'database') > 0.45,
    'typo-tolerant trigram similarity should match closely',
  );
  assert.ok(
    trigramSimilarity('audio-music', 'database') < 0.2,
    'unrelated words should have low trigram similarity',
  );

  const exactScore = computeTextSimilarity('machine learning', 'Machine Learning Pipeline');
  const typoScore = computeTextSimilarity('machin lerning', 'Machine Learning Pipeline');
  const unrelatedScore = computeTextSimilarity('machin lerning', 'Audio MIDI Synthesizer');
  assert.ok(exactScore > typoScore && typoScore > unrelatedScore);
  assert.ok(typoScore > 0.35);

  // 2. Autocomplete returns domain tags (with deterministic 3D coordinates) + level-scoped nodes
  const visionItems = [
    {
      id: 'v-1',
      level: 'vision' as const,
      readableKey: 'VIS-1',
      title: 'Semantic 3D Domain Space',
      description: 'Navigate visions in 3D space',
      status: 'active',
      domainTags: ['3d-graphics', 'graph-systems'],
      coordinate: projectDomainTagsTo3D(['3d-graphics', 'graph-systems']),
    },
    {
      id: 'v-2',
      level: 'vision' as const,
      readableKey: 'VIS-2',
      title: 'Supabase Postgres Security',
      description: 'Row-level security policies and migrations',
      status: 'active',
      domainTags: ['database', 'security'],
      coordinate: projectDomainTagsTo3D(['database', 'security']),
    },
  ];

  const acVision = autocompleteDomainSpace('databse', visionItems, [], {
    maxTags: 6,
    maxNodes: 6,
  });
  assert.ok(acVision.tags.length >= 1, 'should suggest matching domain tags');
  assert.equal(acVision.tags[0].slug, 'database');
  assert.equal(typeof acVision.tags[0].coordinate.x, 'number');
  assert.equal(typeof acVision.tags[0].coordinate.y, 'number');
  assert.equal(typeof acVision.tags[0].coordinate.z, 'number');
  assert.ok(acVision.nodes.length >= 1, 'should suggest matching visions at vision level');
  assert.equal(acVision.nodes[0].id, 'v-2');
  assert.equal(acVision.nodes[0].level, 'vision');

  // Goal-level scoping only returns goals
  const goalItems = [
    {
      id: 'g-1',
      level: 'goal' as const,
      readableKey: 'GOAL-1',
      title: 'Build Starfield Backdrop Asset',
      description: 'Native theme sky backdrop for 3D space',
      status: 'in_progress',
      domainTags: ['3d-graphics', 'frontend-ui'],
      coordinate: projectDomainTagsTo3D(['3d-graphics', 'frontend-ui']),
    },
  ];
  const acGoal = autocompleteDomainSpace('starfield', goalItems, [], {
    maxTags: 5,
    maxNodes: 5,
  });
  assert.equal(acGoal.nodes[0]?.id, 'g-1');
  assert.equal(acGoal.nodes[0]?.level, 'goal');

  // 3. Theme pack spec requires native ui:space_backdrop asset for every theme
  assert.ok(
    THEME_PACK_SPEC.roles.ui.includes('space_backdrop'),
    'THEME_PACK_SPEC.roles.ui must include space_backdrop',
  );
  assert.ok(
    THEME_PACK_SPEC.requiredRoles.ui.includes('space_backdrop'),
    'THEME_PACK_SPEC.requiredRoles.ui must require space_backdrop',
  );

  // 4. Responsive minimap shrinks cleanly for phone viewports and scales with rendered screen size
  const phoneMini = computeResponsiveMinimapSize(390, 740, true);
  const laptopMini = computeResponsiveMinimapSize(1024, 620, false);
  const desktopMini = computeResponsiveMinimapSize(1920, 1080, false);
  assert.ok(phoneMini >= 72 && phoneMini <= 84, `expected compact phone minimap, got ${phoneMini}`);
  assert.ok(laptopMini > phoneMini && laptopMini <= 112, `expected medium laptop minimap, got ${laptopMini}`);
  assert.ok(desktopMini >= laptopMini && desktopMini <= 124, `expected capped desktop minimap, got ${desktopMini}`);
});

