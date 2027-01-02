import test from 'node:test';
import assert from 'node:assert/strict';
import {
  isInternalSubstrateWorkflowSlug,
  mergeCanonicalWorkflows,
  normalizeBrainRecord,
  normalizeBrainsResponse,
  normalizeIntelligenceModelRecord,
  normalizeIntelligenceModelsResponse,
  normalizeWorkflowRecord,
  normalizeWorkflowsResponse,
  resolveProviderProbeCount,
  unwrapVisualStatePayload,
} from './constellationData';
import { shortConstellationLabel } from './constellationLayout';

test('INDRA: normalizes canonical ATAX camelCase intelligence models', () => {
  const result = normalizeIntelligenceModelsResponse({
    models: [
      {
        modelId: 'aion-labs/aion-3.5',
        canonicalModelId: 'aion-labs/aion-3.5',
        runtimeModelId: 'aion-labs/aion-3.5',
        providerId: 'openrouter',
        displayName: 'AionLabs: Aion 3.5',
        providers: [{ providerId: 'openrouter', modelId: 'openrouter/aion-labs/aion-3.5', accountCount: 2 }],
        domainTags: ['Ensemble', 'OpenRouter'],
        dimensions: { reasoning: 78, planning: 74, tool_use: 70, context: 85, execution: 72 },
        intelligenceScore: 76,
        capabilities: ['coding'],
        confidence: 0.85,
        scoreVersion: 'v4-benchmark-grounded',
        enabled: true,
        accountCount: 2,
        readinessStatus: 'ready',
      },
    ],
    notWorkingAccounts: [{ provider: 'groq', alias: 'ALT', health_state: 'not_working', note: '401' }],
    fetchedAt: '2027-01-02T10:00:00.000Z',
  });

  assert.equal(result.valid, true);
  assert.equal(result.droppedCount, 0);
  assert.equal(result.models.length, 1);
  assert.equal(result.models[0].displayName, 'AionLabs: Aion 3.5');
  assert.equal(result.models[0].providerId, 'openrouter');
  assert.deepEqual(result.models[0].domainTags, ['ensemble', 'openrouter']);
  assert.equal(result.models[0].accountCount, 2);
  assert.equal(result.models[0].readinessStatus, 'ready');
  assert.equal(result.notWorkingAccounts?.length, 1);
  assert.equal(shortConstellationLabel(result.models[0].displayName, 18), 'AionLabs: Aion 3.5');
});

test('INDRA: normalizes raw ATAVerse snake_case Supabase rows without crashing t.replace', () => {
  const result = normalizeIntelligenceModelsResponse({
    models: [
      {
        model_id: 'gemini-2.5-pro',
        provider_id: 'google',
        display_name: 'Gemini 2.5 Pro on Google',
        dimensions: { context: 95, reasoning: 91 },
        intelligence_score: 90.2,
        capabilities: ['reasoning', 'coding'],
        confidence: 0.92,
        score_version: 'v4-benchmark-grounded',
        enabled: true,
        domain_tags: ['Google', 'Coding'],
        provider_variants: [],
        runtime_model_id: null,
        live_verified_at: null,
        live_source: null,
      },
      {
        model_id: 'gpt-4o-mini',
        provider_id: 'openai',
        display_name: 'GPT-4o mini',
        enabled: false,
      },
    ],
    notWorkingAccounts: [],
  });

  assert.equal(result.valid, true);
  assert.equal(result.models.length, 1);
  const model = result.models[0];
  assert.equal(model.modelId, 'gemini-2.5-pro');
  assert.equal(model.providerId, 'google');
  assert.equal(model.displayName, 'Gemini 2.5 Pro');
  assert.equal(model.dimensions.reasoning, 91);
  assert.equal(model.dimensions.planning, 0);
  assert.equal(model.dimensions.tool_use, 0);
  assert.deepEqual(model.domainTags, ['google', 'coding']);
  assert.equal(model.providers?.length, 1);
  assert.equal(model.providers?.[0].providerId, 'google');
  assert.equal(shortConstellationLabel(model.displayName, 18), 'Gemini 2.5 Pro');
});

test('INDRA: safely handles undefined, null, and malformed model entries and optional fields', () => {
  assert.equal(normalizeIntelligenceModelRecord(null), null);
  assert.equal(normalizeIntelligenceModelRecord(undefined), null);
  assert.equal(normalizeIntelligenceModelRecord('bad'), null);
  assert.equal(normalizeIntelligenceModelRecord({}), null);

  const onlyId = normalizeIntelligenceModelRecord({
    model_id: 'mystery-model',
    displayName: undefined,
    providerId: null,
    dimensions: null,
    domainTags: [null, 123, '  Alpha  '],
    providers: [null, { provider_id: 'groq' }],
  });
  assert.ok(onlyId);
  assert.equal(onlyId.displayName, 'mystery-model');
  assert.equal(onlyId.providerId, 'other');
  assert.equal(onlyId.dimensions.context, 0);
  assert.deepEqual(onlyId.domainTags, ['alpha']);
  assert.equal(onlyId.providers?.[0].providerId, 'groq');
  assert.equal(onlyId.providers?.[0].modelId, 'mystery-model');
  assert.equal(shortConstellationLabel(onlyId.displayName, 18), 'mystery-model');

  const invalidPayload = normalizeIntelligenceModelsResponse({ ok: true, items: [] });
  assert.equal(invalidPayload.valid, false);
  assert.ok(invalidPayload.error);

  const emptyPayload = normalizeIntelligenceModelsResponse({ models: [] });
  assert.equal(emptyPayload.valid, true);
  assert.equal(emptyPayload.models.length, 0);

  assert.equal(resolveProviderProbeCount(['openai', 'google']), 2);
  assert.equal(resolveProviderProbeCount(4), 4);
  assert.equal(resolveProviderProbeCount(undefined), 0);
});

test('NEURA: rejects stub fallback payloads and preserves canonical brains without fake placeholders', () => {
  const stub = normalizeBrainsResponse({
    ok: true,
    path: '/api/domain-space/brains',
    items: [],
    data: {},
  });
  assert.equal(stub.valid, false);
  assert.ok(stub.error?.includes('/api/domain-space/brains'));

  const validEmpty = normalizeBrainsResponse({ brains: [], workingBrains: [], history: [] });
  assert.equal(validEmpty.valid, true);
  assert.equal(validEmpty.brains.length, 0);
  assert.equal(validEmpty.workingBrains.length, 0);

  const populated = normalizeBrainsResponse({
    brains: [
      { id: 'brain-default', name: 'Primary Brain', is_default: true, scope_key: 'visions:root' },
    ],
    working_brains: [
      { id: 'working-abc', name: 'Ataverse Core', kind: 'working', auto_mount_mode: 'suggest', tags: ['Ataverse'] },
    ],
    selected_working_brain_id: 'working-abc',
  });
  assert.equal(populated.valid, true);
  assert.equal(populated.brains.length, 1);
  assert.equal(populated.brains[0].isDefault, true);
  assert.equal(populated.brains[0].scopeKey, 'visions:root');
  assert.equal(populated.workingBrains.length, 1);
  assert.equal(populated.workingBrains[0].autoMountMode, 'suggest');
  assert.deepEqual(populated.workingBrains[0].tags, ['ataverse']);
  assert.equal(populated.selectedWorkingBrainId, 'working-abc');

  assert.equal(normalizeBrainRecord({}), null);
  assert.equal(normalizeBrainRecord(null), null);
});

test('WORKFLOWS: normalizes canonical workflows, filters internal sentinels, and merges local metadata', () => {
  assert.equal(isInternalSubstrateWorkflowSlug('__atax_visual_substrate_state__'), true);
  assert.equal(isInternalSubstrateWorkflowSlug('__atax_brain_substrate_state__'), true);
  assert.equal(isInternalSubstrateWorkflowSlug('wf-123'), false);

  const resp = normalizeWorkflowsResponse({
    workflows: [
      {
        id: 'wf-1',
        name: 'Release Pipeline Check',
        description: 'Checks CI and releases.',
        status: 'active',
        created_at: '2026-12-04T10:00:00.000Z',
        updated_at: '2026-12-05T10:00:00.000Z',
      },
      {
        id: '__atax_visual_substrate_state__',
        name: 'ATAX Visual Substrate State',
        status: 'archived',
      },
      {
        id: '__atax_brain_substrate_state__',
        name: 'ATAX Brain State',
        status: 'archived',
      },
      null,
    ],
  });
  assert.equal(resp.valid, true);
  assert.equal(resp.workflows.length, 1);
  assert.equal(resp.workflows[0].id, 'wf-1');

  const merged = mergeCanonicalWorkflows(resp.workflows, [
    {
      id: 'wf-1',
      name: 'Old Local Name',
      description: '',
      status: 'draft',
      scope: 'reusable',
      ownerModule: 'techne',
      revision: 3,
      createdAt: '2026-12-04T10:00:00.000Z',
      updatedAt: '2026-12-04T10:00:00.000Z',
    },
    {
      id: 'wf-inst-local',
      name: 'Goal Instance',
      description: 'Local goal workflow',
      status: 'draft',
      scope: 'goal_instance',
      goalId: 'goal-1',
      createdAt: '2026-12-06T10:00:00.000Z',
      updatedAt: '2026-12-06T10:00:00.000Z',
    },
  ]);

  assert.equal(merged.length, 2);
  const wf1 = merged.find((w) => w.id === 'wf-1');
  assert.equal(wf1?.name, 'Release Pipeline Check');
  assert.equal(wf1?.status, 'active');
  assert.equal(wf1?.ownerModule, 'techne');
  assert.equal(wf1?.revision, 3);
  assert.equal(normalizeWorkflowRecord({ id: '__atax_visual_substrate_state__' }), null);

  const invalid = normalizeWorkflowsResponse({ ok: true, items: [] });
  assert.equal(invalid.valid, false);
});

test('VISUAL STATE: unwraps both flat ATAX and wrapped ATAVerse envelopes', () => {
  const flat = { workflows: [{ id: 'wf-1' }], stickyNotes: [] };
  assert.equal(unwrapVisualStatePayload(flat), flat);

  const wrapped = { ok: true, state: { workflows: [{ id: 'wf-2' }] } };
  assert.deepEqual(unwrapVisualStatePayload(wrapped), { workflows: [{ id: 'wf-2' }] });

  assert.equal(unwrapVisualStatePayload(null), null);
});
