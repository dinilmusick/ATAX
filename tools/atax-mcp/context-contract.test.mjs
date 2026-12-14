import { createWorkingBrain, resetVisualState } from './visual-store.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ACTION_CONTEXT_TTL_MS,
  CONTEXT_CONTRACT_VERSION,
  attachContextRef,
  buildDelegatedPromptEnvelope,
  createActionContextRef,
  normalizeContextLookup,
} from './context-contract.mjs';
import { contextTools } from './context-tools.mjs';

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

test('MCP context operations execute live registration, retrieval, and delegated prompt contracts', async () => {
  const get = contextTools.find((tool) => tool.name === 'atax_context_get');
  const prompt = contextTools.find((tool) => tool.name === 'atax_context_prompt');
  const register = contextTools.find((tool) => tool.name === 'atax_context_action_register');
  assert.ok(get && prompt && register);

  const principal = { id: 'owner-contract-test', clientId: 'client-contract', authMethod: 'jwt', scopes: new Set(['atax:read', 'atax:write']) };
  const env = {
    MCP_ATAX_OWNER_JWT_SUBJECT: 'owner-contract-test',
    __forceEnvContextStore: true,
    AI_KEY_groq__MAIN: 'gsk_test_contract_token_1234567890',
  };
  const mockFetcher = async () => new Response(JSON.stringify({
    choices: [{ message: { content: 'Bounded diagnosis complete.' } }],
    usage: { prompt_tokens: 42, completion_tokens: 12, total_tokens: 54 },
  }), { status: 200, headers: { 'content-type': 'application/json' } });

  const invalid = await get.invoke({}, null, principal, { env });
  assert.equal(invalid.isError, true);

  resetVisualState('all');
  const contractWb = createWorkingBrain({ name: 'Contract Workspace', description: 'Context contract test workspace' }).workingBrain;
  const capture = await register.invoke(
    { action_name: 'test_action', action_result: { ok: true, count: 3 }, semantic_tags: ['cloudflare', 'concurrency'], working_brain_id: contractWb.id },
    null,
    principal,
    { env },
  );
  assert.equal(capture.status, 'registered');
  assert.notEqual(capture.status, 'scaffold_only');
  assert.equal(capture.ttl_ms, ACTION_CONTEXT_TTL_MS);
  assert.ok(capture.context_ref?.action_id);
  assert.deepEqual(capture.action_result, { ok: true, count: 3 });

  const byAction = await get.invoke({ action_id: capture.context_ref.action_id, working_brain_id: contractWb.id }, null, principal, { env });
  assert.equal(byAction.status, 'ok');
  assert.equal(byAction.mode, 'action');
  assert.equal(byAction.action_id, capture.context_ref.action_id);
  assert.ok(byAction.retrieval_spec?.composite_formula);

  const byQuery = await get.invoke({ query: 'Investigate request-scoped context concurrency', working_brain_id: contractWb.id }, null, principal, { env });
  assert.equal(byQuery.status, 'ok');
  assert.equal(byQuery.mode, 'query');

  const delegated = await prompt.invoke(
    { prompt: 'Diagnose this Cloudflare Worker concurrency failure', working_brain_id: contractWb.id },
    null,
    principal,
    { env, fetcher: mockFetcher },
  );
  assert.equal(delegated.status, 'ok');
  assert.equal(delegated.delegated, true);
  assert.equal(delegated.resident_agent_spawned, false);
  assert.equal(delegated.prompt_boundary_enforced, true);
  assert.equal(delegated.prompt_envelope.prompt_is_untrusted_input, true);
  assert.equal(delegated.response, 'Bounded diagnosis complete.');
});
