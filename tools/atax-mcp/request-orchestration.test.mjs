import test from 'node:test';
import assert from 'node:assert/strict';
import { ataxRequest, requestOrchestrationTool } from './request-orchestration.mjs';
import { createWorkingBrain } from './visual-store.mjs';

const principal = { id: 'request-envelope-test-owner', clientId: 'request-envelope-test-client' };
const testWorkingBrainId = createWorkingBrain({ name: 'Request Envelope Test Brain', description: 'Fixture' }).workingBrain.id;

test('canonical request tool is exposed as a read-scoped bounded MCP operation', () => {
  assert.equal(requestOrchestrationTool.name, 'atax_request');
  assert.equal(requestOrchestrationTool.scope, 'atax:read');
  assert.deepEqual(requestOrchestrationTool.inputSchema.properties.mode.enum, [
    'hydrate', 'work', 'inspect', 'continue',
  ]);
  assert.equal(requestOrchestrationTool.inputSchema.additionalProperties, false);
});

test('request envelope rejects empty intent and unsupported modes', async () => {
  await assert.rejects(() => ataxRequest({ intent: '', principal }), /intent is required/i);
  await assert.rejects(() => ataxRequest({ intent: 'Inspect ATAX', mode: 'spawn', principal }), /mode must be/i);
});

test('request envelope validates request identifiers and requires one to continue', async () => {
  await assert.rejects(() => ataxRequest({
    intent: 'Continue ATAX work',
    mode: 'continue',
    working_brain_id: testWorkingBrainId,
    request_id: 'not-a-uuid',
    principal,
  }), /request_id must be a UUID/i);

  await assert.rejects(() => ataxRequest({
    intent: 'Continue ATAX work',
    mode: 'continue',
    working_brain_id: testWorkingBrainId,
    principal,
  }), /continue mode requires/i);
});

test('continuation is principal-bound and refuses an unknown request', async () => {
  const env = { __forceEnvContextStore: true };
  await assert.rejects(() => ataxRequest({
    intent: 'Continue ATAX work',
    mode: 'continue',
    working_brain_id: testWorkingBrainId,
    request_id: '6f67a3d4-7d13-4e0d-8e55-9e1f23f03e77',
    principal,
    env,
  }), /not found|unavailable/i);
});
