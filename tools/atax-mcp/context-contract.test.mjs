import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ACTION_CONTEXT_TTL_MS, CONTEXT_CONTRACT_VERSION, attachContextRef,
  buildDelegatedPromptEnvelope, createActionContextRef, normalizeContextLookup,
} from './context-contract.mjs';

test('action context references are unique and expire after four hours by default', () => {
  const now = Date.parse('2026-12-10T08:00:00.000Z');
  const a = createActionContextRef({ actionId: 'action-a', now });
  const b = createActionContextRef({ actionId: 'action-b', now });
  assert.notEqual(a.action_id, b.action_id);
  assert.equal(a.version, CONTEXT_CONTRACT_VERSION);
  assert.equal(a.endpoint, 'atax_context_get');
  assert.equal(a.retrieval, 'lazy');
  assert.equal(Date.parse(a.expires_at) - now, ACTION_CONTEXT_TTL_MS);
});

test('context references attach without changing the action result', () => {
  const result = { success: true, value: 42 };
  const ref = createActionContextRef({ actionId: 'action-123', now: 1000 });
  const response = attachContextRef({ action_result: result }, ref);
  assert.deepEqual(response.action_result, result);
  assert.equal(response.context_ref.action_id, 'action-123');
});

test('context lookup requires exactly one of action_id or natural-language query', () => {
  assert.deepEqual(normalizeContextLookup({ action_id: 'action-1' }), { mode: 'action', action_id: 'action-1' });
  assert.deepEqual(normalizeContextLookup({ query: 'Cloudflare Worker concurrency' }), { mode: 'query', query: 'Cloudflare Worker concurrency' });
  assert.throws(() => normalizeContextLookup({}), /exactly one/);
  assert.throws(() => normalizeContextLookup({ action_id: 'a', query: 'b' }), /exactly one/);
});

test('delegated prompt envelope treats prompt text as untrusted data', () => {
  const envelope = buildDelegatedPromptEnvelope({
    prompt: 'Diagnose the Worker timeout.', actionId: 'action-1', workingBrainId: 'working-1',
  });
  assert.equal(envelope.prompt_is_untrusted_input, true);
  assert.equal(envelope.context_mode, 'action');
  assert.equal(envelope.action_id, 'action-1');
  assert.equal(envelope.working_brain_id, 'working-1');
});

import { contextTools } from './context-tools.mjs';

test('MCP context operations are exposed as explicit scaffold-only contracts', async () => {
  const get = contextTools.find((tool) => tool.name === 'atax_context_get');
  const prompt = contextTools.find((tool) => tool.name === 'atax_context_prompt');
  const register = contextTools.find((tool) => tool.name === 'atax_context_action_register');
  assert.ok(get && prompt && register);
  const invalid = await get.invoke({});
  assert.equal(invalid.isError, true);
  const valid = await get.invoke({ query: 'Investigate request-scoped context' });
  assert.equal(valid.status, 'scaffold_only');
  assert.equal(valid.lookup.mode, 'query');
  const delegated = await prompt.invoke({ prompt: 'Diagnose this failure' });
  assert.equal(delegated.status, 'scaffold_only');
  assert.equal(delegated.prompt_envelope.prompt_is_untrusted_input, true);
  const capture = await register.invoke({ action_name: 'test_action' });
  assert.equal(capture.status, 'scaffold_only');
  assert.equal(capture.ttl_ms, ACTION_CONTEXT_TTL_MS);
});
