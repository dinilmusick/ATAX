import test from 'node:test';
import assert from 'node:assert/strict';
import { classifyIndraOperation, createIndraRoutingPlan, normalizeIndraRequest, INDRA_ROUTING_PROFILES } from './indra-contract.mjs';

test('classifies registered decision and generation operations deterministically', () => {
  assert.equal(classifyIndraOperation('workflow_compose'), 'decision');
  assert.equal(classifyIndraOperation('brain_select'), 'decision');
  assert.equal(classifyIndraOperation('generate'), 'generation');
  assert.equal(classifyIndraOperation('complete'), 'generation');
});
test('rejects unknown operations rather than guessing a route', () => {
  assert.throws(() => classifyIndraOperation('maybe_something'), /Unsupported Indra operation/);
});
test('decision plan uses decision Gravity profile and excludes Intelligence Spec', () => {
  const plan = createIndraRoutingPlan({ operation: 'workflow_compose', payload: { intention: 'inspect repository health', nodeCatalogue: [] }, intelligenceSpec: { reasoning: 90 } });
  assert.equal(plan.service, 'indra');
  assert.equal(plan.operationClass, 'decision');
  assert.equal(plan.gravityProfileId, INDRA_ROUTING_PROFILES.decision);
  assert.equal(plan.executionKind, 'structured_decision');
  assert.equal(plan.intelligenceSpec, null);
  assert.equal(plan.fallbackPolicy, 'same_operation_class_only');
});
test('generation plan preserves Intelligence Spec and Working Brain context', () => {
  const spec = { dimensions: { reasoning: 70, execution: 80 } };
  const plan = createIndraRoutingPlan({ operation: 'generate', payload: { prompt: 'write a summary' }, intelligenceSpec: spec, workingBrainId: 'working-example' });
  assert.equal(plan.operationClass, 'generation');
  assert.equal(plan.gravityProfileId, INDRA_ROUTING_PROFILES.generation);
  assert.equal(plan.executionKind, 'token_generation');
  assert.deepEqual(plan.intelligenceSpec, spec);
  assert.equal(plan.workingBrainId, 'working-example');
});
test('rejects operation-class overrides that conflict with the operation', () => {
  assert.throws(() => normalizeIndraRequest({ operation: 'generate', operationClass: 'decision' }), /belongs to "generation"/);
});
test('rejects malformed payloads', () => {
  assert.throws(() => normalizeIndraRequest({ operation: 'generate', payload: [] }), /payload must be an object/);
});
