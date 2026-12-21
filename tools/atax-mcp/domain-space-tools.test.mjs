import { wrapHandlerWithWorkflowBridge } from './test-session-bootstrap.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { PUBLIC_MCP_TOOL_NAMES } from '../../shared/techne-workflow-contract.mjs';
import { createHash } from 'node:crypto';
import { createHandler as _rawCreateRuntimeHandler } from './worker.mjs';
const createRuntimeHandler = (...args) => wrapHandlerWithWorkflowBridge(_rawCreateRuntimeHandler(...args));
import { ensureTestWorkingBrainSession, createSessionBindingRpcHandler } from './test-session-bootstrap.mjs';
import { addAttachedCapability, addCustomDomainNode, addCustomEdge, addStickyNote, resetBrainState } from './brain-store.mjs';
import { distance3D, extractTagsFromText, normalizeSlug, projectTagsTo3D, tagSimilarity } from './domain-space-tools.mjs';
import {
  analyzeSemanticDistortion,
  clearNeuralTagVectorCache,
  resolveWorkersAINeuralVectors,
} from '../../shared/semantic-nlp-kernel.mjs';
import { ATAX_MODULES } from '../../shared/atax-module-registry.mjs';

const token = 'virtual-brain-test-token-1234567890';
const tokenSha = createHash('sha256').update(token).digest('hex');
const env = {
  SUPABASE_URL: 'https://vcaerawuwffziufvpbvw.supabase.co',
  SUPABASE_SERVICE_ROLE_KEY: 'dummy-service-role-jwt',
  MCP_SHARED_TOKEN_SHA256: tokenSha,
  MCP_SHARED_SUBJECT: 'brain-agent-tester',
  MCP_SHARED_SCOPES: 'atax:read atax:write',
  MCP_TOOL_SURFACE: 'modules',
};

const mockNodes = [
  {
    id: 'vis-3d-space',
    node_key: 'VIS-3D',
    level: 'vision',
    title: '3D Semantic Domain Space',
    description: 'Spatial 3D graph with pixel billboards and starry sky',
    status: 'active',
    metadata: { domainTags: ['3d-graphics', 'graph-systems', 'frontend-ui'] },
  },
  {
    id: 'vis-audio-synth',
    node_key: 'VIS-AUDIO',
    level: 'vision',
    title: 'Procedural Audio Synthesizer',
    description: 'MIDI and audio track generation engine',
    status: 'active',
    metadata: { domainTags: ['audio-music', 'performance'] },
  },
  {
    id: 'vis-bridge-av',
    node_key: 'VIS-BRIDGE',
    level: 'vision',
    title: 'Audio-Reactive 3D Visualizer',
    description: 'Real-time 3D shader graphics driven by live audio MIDI streams',
    status: 'active',
    metadata: { domainTags: ['3d-graphics', 'audio-music', 'performance'] },
  },
  {
    id: 'goal-3d-core',
    node_key: 'GOAL-3D-CORE',
    level: 'goal',
    parent_id: 'vis-3d-space',
    title: 'Billboard Renderer Core',
    description: 'Core 3D graphics graph renderer',
    status: 'active',
    metadata: { domainTags: ['3d-graphics', 'graph-systems'] },
  },
  {
    id: 'goal-3d-billing',
    node_key: 'GOAL-3D-BILLING',
    level: 'goal',
    parent_id: 'vis-3d-space',
    title: 'Subscription Billing Integration',
    description: 'Stripe invoice checkout for pro 3D themes',
    status: 'active',
    metadata: { domainTags: ['fintech', 'payments', 'invoice'] },
  },
];

const mockCaps = [
  {
    id: 'cap-3d-canvas',
    slug: 'canvas-3d-billboard-engine',
    name: 'Canvas 3D Billboard Engine',
    description: 'Lightweight 3D graphics and graph systems renderer for low-spec hardware',
    status: 'active',
    metadata: { domainTags: ['3d-graphics', 'graph-systems', 'performance'] },
  },
];

function createTestHandler() {
  const handleSessionRpc = createSessionBindingRpcHandler();
  const ledger = {
    rpc: async (name, params = {}) => {
      const out = handleSessionRpc(name, params);
      if (out.handled) return out.value;
      if (name === 'atax_work_node_query_graph_v1') return { nodes: mockNodes, sockets: [], metrics: {} };
      return { ok: true, rpc: name };
    },
    request: async (path) => {
      if (path.startsWith('capabilities?')) return mockCaps;
      return [];
    },
  };
  return createRuntimeHandler(fetch, async (e) => ({ ...e, __ledgerDb: ledger }));
}

async function rpc(handler, method, params = {}) {
  const sessionId = 'domain-space-test-session';
  if (method === 'tools/call') {
    await ensureTestWorkingBrainSession(handler, env, { token, sessionId, workspaceName: 'Domain Space Test Workspace' });
  }
  const res = await handler(
    new Request('https://atax.example/mcp', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}`, 'Mcp-Session-Id': sessionId },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
    }),
    env,
  );
  return res.json();
}

async function visionsOp(handler, operation, input = {}) {
  const res = await rpc(handler, 'tools/call', {
    name: 'atax_module_brains',
    arguments: { operation, input },
  });
  return res.result.structuredContent.result;
}

test('Virtual Brain MCP operations stay inside the 7-endpoint module surface and support full memory/roam/bridge/gap/consolidation lifecycle', async () => {
  resetBrainState('all');
  const handler = createTestHandler();

  // 1. Public MCP surface remains strictly 7 module endpoints
  const listed = await rpc(handler, 'tools/list');
  const publicTools = listed.result.tools.map((t) => t.name);
  assert.deepEqual(publicTools, [...PUBLIC_MCP_TOOL_NAMES]);

  // 2. Store memories positioned automatically in 3D via domain_tags (with provenance + overlap detection)
  const m1 = await visionsOp(handler, 'atax_domain_space_memory_store', {
    name: 'Mac Mini DPR Cap',
    text: 'Always cap 3D canvas DPR at 1.5 and avoid WebGL to prevent Mac Mini crashes.',
    domain_tags: ['3d-graphics', 'performance'],
    source_ref: 'commit:a24bdce',
  });
  assert.equal(m1.memory.noteType, 'memory');
  assert.deepEqual(m1.coordinate, projectTagsTo3D(['3d-graphics', 'performance']));
  assert.equal(m1.memory.sourceRef, 'commit:a24bdce');

  const m2 = await visionsOp(handler, 'atax_domain_space_memory_store', {
    name: '3D Idle FPS Throttle',
    text: 'Throttle idle 3D starfield animation to 18fps for old Mac Mini thermal safety.',
    domain_tags: ['3d-graphics', 'performance'],
  });
  assert.ok(m2.nearbyRelatedMemories.length >= 1, 'should detect overlapping memory in same 3D region');
  assert.equal(m2.nearbyRelatedMemories[0].id, m1.memory.id);

  // Store a regional rule_set in the same 3D neighborhood
  const rule = await visionsOp(handler, 'atax_domain_space_memory_store', {
    name: '3D Rendering Rules',
    note_type: 'rule_set',
    text: '1. Keep pure Canvas 2D billboards\n2. Never add heavy 3D WebGL meshes',
    domain_tags: ['3d-graphics', 'performance'],
  });
  assert.equal(rule.memory.noteType, 'rule_set');

  // 3. Roam the 3D space: retrieves visions, capabilities, memories, applicableRules, reinforces salience, and sets live agentAttention
  const roam = await visionsOp(handler, 'atax_domain_space_roam', {
    domain_tags: ['3d-graphics', 'performance'],
    radius: 450,
    label: 'Inspecting 3D performance region',
  });
  assert.ok(roam.visions.some((v) => v.id === 'vis-3d-space'));
  assert.ok(roam.capabilities.some((c) => c.readableKey === 'canvas-3d-billboard-engine'));
  assert.ok(roam.memories.some((m) => m.id === m1.memory.id));
  assert.ok(roam.applicableRules.some((r) => r.id === rule.memory.id));
  assert.equal(roam.attention.label, 'Inspecting 3D performance region');

  // Verify salience & recall_count reinforcement via attention_get
  const attn = await visionsOp(handler, 'atax_domain_space_attention_get', {});
  assert.equal(attn.attention.label, 'Inspecting 3D performance region');
  const recalledM1 = attn.topSalientMemories.find((m) => m.id === m1.memory.id);
  assert.ok(recalledM1 && recalledM1.recallCount >= 1);

  // 4. Suggest capabilities for a Vision
  const capSug = await visionsOp(handler, 'atax_domain_space_suggest_capabilities', {
    vision_id: 'vis-3d-space',
  });
  assert.equal(capSug.suggestions[0]?.capabilitySlug, 'canvas-3d-billboard-engine');

  // 5. Cross-domain bridge discovery between 3d-graphics and audio-music
  const bridge = await visionsOp(handler, 'atax_domain_space_bridge', {
    from_tags: ['3d-graphics'],
    to_tags: ['audio-music'],
  });
  assert.equal(bridge.bridges[0]?.id, 'vis-bridge-av');

  // 6. Capability gap radar flags audio-music vision (no audio capability exists)
  const gaps = await visionsOp(handler, 'atax_domain_space_capability_gaps', {
    min_coverage_score: 0.45,
  });
  assert.ok(gaps.gaps.some((g) => g.id === 'vis-audio-synth'));

  // 7. Update memory tags & verify 3D coordinate updates
  const retagged = await visionsOp(handler, 'atax_domain_space_tags_set', {
    entity_type: 'memory',
    entity_id: m2.memory.id,
    domain_tags: ['3d-graphics', 'performance', 'frontend-ui'],
  });
  assert.deepEqual(retagged.coordinate, projectTagsTo3D(['3d-graphics', 'performance', 'frontend-ui']));

  // 8. Sleep-cycle consolidation distills m1 + m2 into a canonical rule_set and archives raw notes
  const cons = await visionsOp(handler, 'atax_domain_space_consolidate', {
    memory_ids: [m1.memory.id, m2.memory.id],
    synthesized_title: 'Mac Mini 3D Rendering Standards',
    synthesized_rules: ['Cap DPR at 1.5', 'Throttle idle starfield to 18fps'],
  });
  assert.equal(cons.consolidated, true);
  assert.equal(cons.ruleSet.noteType, 'rule_set');
  assert.equal(cons.archivedMemoryIds.length, 2);

  resetBrainState('all');
});

test('Hybrid CF-native NLP pulls unmapped synonyms & morphological variants together and guards Workers AI quota', async () => {
  clearNeuralTagVectorCache();

  // 1. Unmapped synonyms with ZERO shared letters pull near each other (0 Workers AI Neurons)
  const cFintech = projectTagsTo3D(['fintech']);
  const cPayroll = projectTagsTo3D(['payroll']);
  const cSynth = projectTagsTo3D(['synth']);
  const dRelated = distance3D(cFintech, cPayroll);
  const dUnrelated = distance3D(cFintech, cSynth);
  assert.ok(
    dRelated < dUnrelated,
    `expected fintech<->payroll (${dRelated.toFixed(1)}) closer than fintech<->synth (${dUnrelated.toFixed(1)})`,
  );
  const simFP = tagSimilarity(['fintech'], ['payroll']);
  assert.ok(simFP.similarity > 0.35, `expected high concept similarity for fintech<->payroll, got ${simFP.similarity}`);
  assert.ok(simFP.sharedConcepts.includes('finance'));

  // 2. Unmapped morphological variants pull together via FastText subword n-grams + stemmer
  const simMorph = tagSimilarity(['authenticator'], ['authentication']);
  assert.ok(simMorph.similarity > 0.35, `expected strong subword similarity, got ${simMorph.similarity}`);

  // 3. Quota-frugal Workers AI: skips locally covered tags, batches unknown tags, and caches forever in-isolate
  const aiCalls = [];
  const mockEnv = {
    AI: {
      run: async (model, payload) => {
        aiCalls.push({ model, text: payload.text });
        // Return nearly identical 16-dim neural embeddings for espresso & cappuccino, orthogonal for telescope
        return {
          data: payload.text.map((t) =>
            t.includes('espresso')
              ? [0.9, 0.4, 0.1, 0.0, 0.2, 0.1, 0.0, 0.3]
              : t.includes('cappuccino')
                ? [0.88, 0.42, 0.12, 0.01, 0.21, 0.09, 0.02, 0.29]
                : [-0.2, -0.7, 0.6, 0.4, -0.3, 0.5, -0.4, -0.1],
          ),
        };
      },
    },
  };

  // Locally covered tag 'fintech' must NOT trigger Workers AI (0 Neurons spent)
  const localOnly = await resolveWorkersAINeuralVectors(['fintech', 'payroll'], { env: mockEnv });
  assert.equal(aiCalls.length, 0, 'locally covered tags must spend 0 Workers AI Neurons');
  assert.deepEqual(localOnly, {});

  // Genuinely unmapped tags trigger exactly 1 batched AI call
  const neural = await resolveWorkersAINeuralVectors(['espresso', 'cappuccino', 'telescope'], { env: mockEnv });
  assert.equal(aiCalls.length, 1, 'unmapped tags should be batched into 1 single Workers AI call');
  assert.equal(aiCalls[0].model, '@cf/baai/bge-small-en-v1.5');
  assert.ok(neural.espresso && neural.cappuccino && neural.telescope);

  const cEsp = projectTagsTo3D(['espresso'], undefined, neural);
  const cCap = projectTagsTo3D(['cappuccino'], undefined, neural);
  const cTel = projectTagsTo3D(['telescope'], undefined, neural);
  assert.ok(
    distance3D(cEsp, cCap) < distance3D(cEsp, cTel),
    'Workers AI neural embeddings must pull espresso closer to cappuccino than telescope in 3D space',
  );

  // Second call hits in-isolate cache -> 0 additional Workers AI calls!
  await resolveWorkersAINeuralVectors(['espresso', 'cappuccino'], { env: mockEnv });
  assert.equal(aiCalls.length, 1, 'cached tags must never consume additional Workers AI Neurons');

  clearNeuralTagVectorCache();
});

test('Undistorted high-D context_pack and distortion_audit work inside the 7-endpoint MCP surface', async () => {
  resetBrainState('all');
  const handler = createTestHandler();

  // Public surface MUST stay strictly at 7 endpoints
  const listed = await rpc(handler, 'tools/list');
  assert.deepEqual(listed.result.tools.map((t) => t.name), [...PUBLIC_MCP_TOOL_NAMES]);

  // 1. Undistorted high-D roam inside the 7-endpoint MCP surface
  const pack = await visionsOp(handler, 'atax_domain_space_roam', {
    domain_tags: ['3d-graphics', 'performance'],
  });
  assert.equal(pack.operation, 'atax_domain_space_roam');
  assert.ok(pack.visions.some((v) => v.id === 'vis-3d-space'));
  assert.ok(pack.capabilities.some((c) => c.readableKey === 'canvas-3d-billboard-engine'));

  // 2. Distortion audit operation runs cleanly inside atax_module_brains
  const audit = await visionsOp(handler, 'atax_domain_space_distortion_audit', {
    portal_min_similarity: 0.25,
    portal_min_distance_2d: 150,
    fault_max_distance_2d: 2000,
    fault_max_similarity: 0.4,
  });
  assert.equal(audit.operation, 'atax_domain_space_distortion_audit');
  assert.equal(audit.evaluatedNodes, 3);
  assert.ok(Array.isArray(audit.portals));
  assert.ok(Array.isArray(audit.faultZones));

  // 3. Direct distortion analyzer detects both torn-neighbor Portals and false-neighbor Fault Zones with ×N multiplier
  const synthetic = analyzeSemanticDistortion([
    { id: 'n-fin-1', title: 'Billing', x: 0, y: 0, domainTags: ['fintech', 'payments'] },
    { id: 'n-fin-2', title: 'Payroll', x: 1400, y: 0, domainTags: ['fintech', 'payments'] }, // torn neighbor (far in 2D, identical in high-D)
    { id: 'n-audio', title: 'Synth', x: 180, y: 40, domainTags: ['synth', 'midi'] }, // false neighbor (close in 2D, unrelated in high-D)
  ]);
  assert.ok(
    synthetic.portals.some((p) => p.sourceId === 'n-fin-1' && p.targetId === 'n-fin-2'),
    'should detect torn-neighbor Wormhole Portal between far-apart identical-domain nodes',
  );
  const fault = synthetic.faultZones.find(
    (f) =>
      (f.sourceId === 'n-fin-1' && f.targetId === 'n-audio') ||
      (f.sourceId === 'n-audio' && f.targetId === 'n-fin-1'),
  );
  assert.ok(fault, 'should detect false-neighbor Fault Zone between close unrelated nodes');
  assert.ok(fault.distanceMultiplier >= 2.0, `expected multiplier >= 2.0x, got ${fault.distanceMultiplier}`);
  assert.equal(fault.midX, 90);
  assert.equal(fault.midY, 20);

  // 4. Connection-induced semantic warp: connecting vis-3d-space <-> vis-audio-synth boosts high-D affinity in context_pack & roam
  addCustomEdge({
    scopeKey: 'visions:root',
    source: 'vis-3d-space',
    target: 'vis-audio-synth',
    label: 'sync',
  });
  const connectedPack = await visionsOp(handler, 'atax_domain_space_roam', {
    entity_id: 'vis-3d-space',
    radius: 1500,
  });
  const boostedAudio = connectedPack.visions.find((v) => v.id === 'vis-audio-synth');
  assert.ok(boostedAudio && boostedAudio.connectionBoost > 0, 'connected Vision must receive edge-warp connectionBoost');

  // 5. Nested parent-tag-anchored semantic space: roam + distortion_audit scoped to parent Vision
  const nestedPack = await visionsOp(handler, 'atax_domain_space_roam', {
    parent_id: 'vis-3d-space',
  });
  assert.equal(nestedPack.operation, 'atax_domain_space_roam');
  const coreGoal = nestedPack.goals.find((g) => g.id === 'goal-3d-core');
  assert.ok(coreGoal && coreGoal.score > 0.4, 'parent-aligned Goal must score strongly under parent_id roam');

  const nestedAudit = await visionsOp(handler, 'atax_domain_space_distortion_audit', {
    scope_level: 'vision',
    parent_id: 'vis-3d-space',
  });
  assert.equal(nestedAudit.scopeLevel, 'vision');
  assert.equal(nestedAudit.parentId, 'vis-3d-space');
  assert.equal(nestedAudit.evaluatedNodes, 2);

  resetBrainState('all');
});

test('Audit regression fixes: tag hygiene, customDomainNodes, attachedCapabilities, full subtree scoping, memory count consistency, bridge/gap guards, 3D distortion, and telemetry', async () => {
  resetBrainState('all');

  // 1. Tag hygiene: strip trailing punctuation, prevent polysemous account->finance, enforce word boundaries
  assert.equal(normalizeSlug('accounts.'), 'accounts');
  assert.equal(normalizeSlug('dinilmusick.'), 'dinilmusick');
  assert.equal(tagSimilarity(['fintech'], ['account']).sharedConcepts.includes('finance'), false);
  assert.equal(tagSimilarity(['fintech'], ['accounting']).sharedConcepts.includes('finance'), true);
  const ghTags = extractTagsFromText('GitHub repository migration for AUDIOSAMPLES_DINILMUSICK state projection', 8);
  assert.equal(ghTags.includes('database'), false, 'bare migration must not tag database');
  assert.equal(ghTags.includes('audio-music'), false, 'AUDIOSAMPLES_DINILMUSICK must not tag audio-music');
  assert.equal(ghTags.includes('3d-graphics'), false, 'state projection must not tag 3d-graphics');

  // 2. Unify customDomainNodes + attachedCapabilities + connectionBoost
  const cv1 = addCustomDomainNode({
    scopeKey: 'visions:root',
    domainKind: 'vision',
    title: 'Custom Graph Vision A',
    description: 'Canvas vision for workflow automation',
    x: 100,
    y: 100,
  });
  const cv2 = addCustomDomainNode({
    scopeKey: 'visions:root',
    domainKind: 'vision',
    title: 'Custom Audio Vision B',
    description: 'Synthesizer MIDI studio',
    x: 400,
    y: 100,
  });
  addCustomEdge({
    scopeKey: 'visions:root',
    source: cv1.id,
    target: cv2.id,
    label: 'linked',
  });
  addAttachedCapability({
    scopeKey: 'visions:root',
    kind: 'capability',
    targetId: 'skill-cap:8',
    targetSlug: 'security-audit',
    title: 'Application Security Audit',
    description: 'Audit application code and infrastructure for security vulnerabilities',
    x: 200,
    y: 200,
  });

  // Add an empty placeholder sticky note to verify consistent activeMemoryCount
  addStickyNote({
    scopeKey: 'visions:root',
    noteType: 'context',
    name: 'Empty Placeholder',
    text: '',
    x: 0,
    y: 0,
  });

  const handler = createTestHandler();

  const customPack = await visionsOp(handler, 'atax_domain_space_roam', {
    entity_id: cv1.id,
    radius: 1500,
  });
  assert.ok(customPack.pipelineTelemetry, 'roam must return pipelineTelemetry');
  assert.equal(customPack.pipelineTelemetry.neuralCacheStats.workersAICallsOnRead, 0);
  const linkedPeer = customPack.visions.find((v) => v.id === cv2.id);
  assert.ok(linkedPeer && linkedPeer.connectionBoost > 0, 'wired customDomainNode must receive connectionBoost');

  // 3. Attached capabilities indexed & task/goal lookup supported in suggest_capabilities
  const secSug = await visionsOp(handler, 'atax_domain_space_suggest_capabilities', {
    query: 'security audit vulnerability infrastructure',
  });
  assert.ok(
    secSug.suggestions.some((s) => s.capabilitySlug === 'security-audit'),
    'attachedCapabilities must be indexed in suggest_capabilities',
  );
  const goalSug = await visionsOp(handler, 'atax_domain_space_suggest_capabilities', {
    goal_id: 'goal-3d-core',
  });
  assert.equal(goalSug.entityId, 'goal-3d-core');
  assert.equal(goalSug.entityType, 'goal');

  // 4. Consistent activeMemoryCount between attention_get and consolidate (empty placeholders excluded)
  const attn = await visionsOp(handler, 'atax_domain_space_attention_get', {});
  const cons = await visionsOp(handler, 'atax_domain_space_consolidate', { dry_run: true });
  assert.equal(attn.activeMemoryCount, 0);
  assert.equal(cons.activeMemoryCount, 0);
  assert.equal(attn.emptyPlaceholderCount, 1);
  assert.equal(cons.emptyPlaceholderCount, 1);

  // 5. Bridge min_side_similarity filters one-sided nodes
  const strictBridge = await visionsOp(handler, 'atax_domain_space_bridge', {
    from_tags: ['3d-graphics'],
    to_tags: ['audio-music'],
    entity_types: ['vision'],
    min_side_similarity: 0.25,
  });
  assert.ok(strictBridge.bridges.every((b) => b.fromSimilarity >= 0.25 && b.toSimilarity >= 0.25));
  assert.ok(strictBridge.bridges.some((b) => b.id === 'vis-bridge-av'));

  // 6. Distortion audit includes customDomainNodes, 3D distortion summary, and relaxed positions
  const audit = await visionsOp(handler, 'atax_domain_space_distortion_audit', {});
  assert.ok(audit.evaluatedNodes >= 5, 'distortion_audit must include customDomainNodes');
  assert.ok(audit.distortion3D && typeof audit.distortion3D.meanError === 'number');
  assert.ok(Array.isArray(audit.recommendedPositions));

  // 7. atax_domain_space_tags_set persists tags on customDomainNodes in brain_store
  const customTagged = await visionsOp(handler, 'atax_domain_space_tags_set', {
    entity_type: 'vision',
    entity_id: cv1.id,
    domain_tags: ['workflow-automation', 'mcp-tools'],
  });
  assert.equal(customTagged.persisted, true);
  assert.equal(customTagged.storage, 'brain_store');
  assert.deepEqual(customTagged.domainTags, ['workflow-automation', 'mcp-tools']);

  resetBrainState('all');
});
