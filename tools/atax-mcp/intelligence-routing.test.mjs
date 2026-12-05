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
    { minimum: 70, dimensions: { reasoning: 80, planning: 70, tool_use: 60, context: 80, execution: 70 } },
    { modelId: 'test-model', dimensions: { reasoning: 90, planning: 80, tool_use: 80, context: 90, execution: 80 }, domainTags: [], requiredCapabilities: [] },
  );
  assert.equal(fit.eligible, true);
  assert.equal(fit.missingCapabilities.length, 0);
});

test('routing prefers eligible higher-fit candidates and then deadline pressure', () => {
  const candidates = rankIntelligenceCandidates(
    { minimum: 60, dimensions: { reasoning: 60, planning: 60, tool_use: 50, context: 60, execution: 50 } },
    [
      { modelId: 'slow-low-fit', deadlineAt: '2099-01-01T00:00:00Z', profile: { dimensions: { reasoning: 60, planning: 60, tool_use: 50, context: 60, execution: 50 }, domainTags: [], requiredCapabilities: [] } },
      { modelId: 'strong', deadlineAt: '2027-01-01T00:00:00Z', profile: { dimensions: { reasoning: 90, planning: 90, tool_use: 90, context: 90, execution: 90 }, domainTags: [], requiredCapabilities: [] } },
    ],
    Date.parse('2026-12-02T00:00:00Z'),
  );
  assert.equal(candidates[0].modelId, 'strong');
});

test('candidate with insufficient required dimension is ineligible even with high aggregate score', () => {
  const fit = intelligenceFit(
    { minimum: 50, dimensions: { reasoning: 90, planning: 50, tool_use: 50, context: 50, execution: 50 } },
    { modelId: 'weak-reasoning', dimensions: { reasoning: 75, planning: 99, tool_use: 99, context: 99, execution: 99 }, domainTags: [], requiredCapabilities: [] },
  );
  assert.equal(fit.eligible, false);
  assert.deepEqual(fit.missingDimensions, ['reasoning']);
});

test('missing domain tags or capabilities mark candidate ineligible', () => {
  const missingDomain = intelligenceFit(
    { dimensions: { reasoning: 60 }, domainTags: ['supabase', 'audio-dsp'], requiredCapabilities: ['inference'] },
    { modelId: 'm1', dimensions: { reasoning: 90, planning: 90, tool_use: 90, context: 90, execution: 90 }, domainTags: ['supabase'], requiredCapabilities: ['inference'] },
  );
  assert.equal(missingDomain.eligible, false);
  assert.deepEqual(missingDomain.missingDomains, ['audio-dsp']);

  const missingCap = intelligenceFit(
    { dimensions: { reasoning: 60 }, domainTags: ['supabase'], requiredCapabilities: ['inference', 'tools'] },
    { modelId: 'm2', dimensions: { reasoning: 90, planning: 90, tool_use: 90, context: 90, execution: 90 }, domainTags: ['supabase'], requiredCapabilities: ['inference'] },
  );
  assert.equal(missingCap.eligible, false);
  assert.deepEqual(missingCap.missingCapabilities, ['tools']);
});

test('weights, partial dimension matches, unhealthy candidates, and quota availability affect ranking', () => {
  const ranked = rankIntelligenceCandidates(
    {
      minimum: 50,
      dimensions: { reasoning: 80, planning: 60, tool_use: 80, context: 60, execution: 60 },
      weights: { reasoning: 5, planning: 1, tool_use: 5, context: 1, execution: 1 },
      domainTags: ['coding'],
      requiredCapabilities: ['inference'],
    },
    [
      {
        modelId: 'unhealthy-strong',
        healthy: false,
        quotaRemaining: 100,
        profile: { dimensions: { reasoning: 95, planning: 95, tool_use: 95, context: 95, execution: 95 }, domainTags: ['coding'], requiredCapabilities: ['inference'] },
      },
      {
        modelId: 'zero-quota',
        healthy: true,
        quotaRemaining: 0,
        profile: { dimensions: { reasoning: 95, planning: 95, tool_use: 95, context: 95, execution: 95 }, domainTags: ['coding'], requiredCapabilities: ['inference'] },
      },
      {
        modelId: 'healthy-eligible',
        healthy: true,
        quotaRemaining: 10,
        deadlineAt: '2026-12-03T00:00:00Z',
        profile: { dimensions: { reasoning: 85, planning: 70, tool_use: 85, context: 70, execution: 70 }, domainTags: ['coding'], requiredCapabilities: ['inference'] },
      },
    ],
    Date.parse('2026-12-02T00:00:00Z'),
  );
  assert.equal(ranked[0].modelId, 'healthy-eligible');
  assert.equal(ranked[0].available, true);
  assert.equal(ranked[1].routingScore, 0);
  assert.equal(ranked[2].routingScore, 0);
});
