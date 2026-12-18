import assert from 'node:assert/strict';
import { test } from 'node:test';
import { agentBridgeTools } from './agent-bridge-tools.mjs';
import { ATAX_MODULES } from '../../shared/atax-module-registry.mjs';

const find = name => agentBridgeTools.find(tool => tool.name === name);

test('agent bridge lists only registered externally-created sessions', async () => {
  const out = await find('atax_agent_sessions_list').invoke({}, null, null, {
    env: { __ataxAgentBridge: { listAgents: async () => [{ id: 'agent-session-1' }] } },
  });
  assert.equal(out.count, 1);
  assert.equal(out.agents[0].id, 'agent-session-1');
});

test('agent message requires explicit Working Brain scope', async () => {
  let received;
  const out = await find('atax_agent_message').invoke(
    { agentId: 'agent-1', message: 'Inspect the brain model.', workingBrainId: 'wb-atx' },
    null, null,
    { env: { __ataxAgentBridge: { sendMessage: async input => { received = input; return { accepted: true }; } } } },
  );
  assert.equal(received.workingBrainId, 'wb-atx');
  assert.equal(out.accepted, true);
  await assert.rejects(
    find('atax_agent_message').invoke({ agentId: 'agent-1', message: 'Inspect this' }, null, null, { env: { __ataxAgentBridge: { sendMessage: async () => ({}) } } }),
    /workingBrainId is required/,
  );
});

test('agent bridge fails closed without adapter and has no spawn fallback', async () => {
  await assert.rejects(find('atax_agent_sessions_list').invoke({}, null, null, { env: {} }), /adapter is not configured/);
  assert.equal(agentBridgeTools.some(tool => /spawn|schedule/i.test(tool.name)), false);
});

test('agent bridge remains discoverable through the fixed seven-module registry', () => {
  assert.equal(ATAX_MODULES.length, 9);
  const deployments = ATAX_MODULES.find(module => module.id === 'deployments');
  assert.ok(deployments.toolPrefixes.includes('atax_agent_'));
  assert.ok(agentBridgeTools.every(tool => tool.name.startsWith('atax_agent_')));
});
