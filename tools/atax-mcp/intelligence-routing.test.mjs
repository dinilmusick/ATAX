import test from 'node:test';
import assert from 'node:assert/strict';
import {
  intelligenceFit,
  rankIntelligenceCandidates,
  validateDecompositionFlow,
} from './intelligence-routing.mjs';

test('Vision decomposes only into Goals', () => {
  const flow = validateDecompositionFlow('vision', {
    kind: 'parallel',
    children: [
      { id: 'g1', socketType: 'goal' },
      { id: 'g2', socketType: 'goal' },
    ],
    edges: [{ from: 'g1', to: 'g2', kind: 'parallel' }],
  });
  assert.equal(flow.parentType, 'vision');
});

test('Goal decomposes only into Tasks and supports conditional branching', () => {
  const flow = validateDecompositionFlow('goal', {
    kind: 'conditional',
    children: [
      { id: 't1', socketType: 'task' },
      { id: 't2', socketType: 'task' },
    ],
    edges: [{ from: 't1', to: 't2', kind: 'conditional', condition: { field: 'status', equals: 'success' } }],
  });
  assert.equal(flow.edges[0].kind, 'conditional');
});

test('Tasks cannot contain decomposition children', () => {
  assert.throws(() => validateDecompositionFlow('task', {
    children: [{ id: 'child', socketType: 'task' }],
  }), /tasks are execution sockets/);
});

test('intelligence suitability is independent from authorization', () => {
  const fit = intelligenceFit(
    { minimum: 70, dimensions: { reasoning: 80, planning: 70, domain: 50, tool_use: 60, context: 80, execution: 70 } },
    { modelId: 'test-model', dimensions: { reasoning: 90, planning: 80, domain: 70, tool_use: 80, context: 90, execution: 80 }, requiredCapabilities: [] },
  );
  assert.equal(fit.eligible, true);
  assert.equal(fit.missingCapabilities.length, 0);
});

test('routing prefers eligible higher-fit candidates and then deadline pressure', () => {
  const candidates = rankIntelligenceCandidates(
    { minimum: 60, dimensions: { reasoning: 60, planning: 60, domain: 50, tool_use: 50, context: 60, execution: 50 } },
    [
      { modelId: 'slow-low-fit', deadlineAt: '2099-01-01T00:00:00Z', profile: { dimensions: { reasoning: 60, planning: 60, domain: 50, tool_use: 50, context: 60, execution: 50 }, requiredCapabilities: [] } },
      { modelId: 'strong', deadlineAt: '2027-01-01T00:00:00Z', profile: { dimensions: { reasoning: 90, planning: 90, domain: 90, tool_use: 90, context: 90, execution: 90 }, requiredCapabilities: [] } },
    ],
    Date.parse('2026-12-02T00:00:00Z'),
  );
  assert.equal(candidates[0].modelId, 'strong');
});


test('domain matching is tag based and independent from numeric dimensions', () => {
  const req = normalizeIntelligenceRequirement({ dimensions: { reasoning: 50, planning: 50, tool_use: 0, context: 0, execution: 0 }, domainTags: ['supabase'] });
  const profile = normalizeIntelligenceProfile({ dimensions: { reasoning: 90, planning: 90, tool_use: 90, context: 90, execution: 90 }, domainTags: ['supabase','typescript'] });
  const fit = intelligenceFit(req, profile);
  assert.equal(fit.eligible, true);
  const missing = intelligenceFit(req, normalizeIntelligenceProfile({ ...profile, domainTags: ['audio-dsp'] }));
  assert.equal(missing.eligible, false);
  assert.deepEqual(missing.missingDomainTags, ['supabase']);
});

test('model profiles use exactly five numeric dimensions', () => {
  const req = normalizeIntelligenceRequirement({ domainTags: ['coding'], reasoning: 80, planning: 70, tool_use: 60, context: 50, execution: 90 });
  assert.deepEqual(Object.keys(req.dimensions), ['reasoning','planning','tool_use','context','execution']);
  assert.deepEqual(req.domainTags, ['coding']);
});
