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

test('agent message uses bridge adapter and validates target/message', async () => {
  let received;
  const out = await find('atax_agent_message').invoke(
    { agentId: 'agent-1', message: 'Please inspect the ATAX brain model.' },
    null,
    null,
    { env: { __ataxAgentBridge: { sendMessage: async input => { received = input; return { accepted: true }; } } } },
  );
  assert.equal(received.agentId, 'agent-1');
  assert.equal(out.accepted, true);
  await assert.rejects(
    find('atax_agent_message').invoke({ agentId: 'agent-1', message: ' ' }, null, null, { env: { __ataxAgentBridge: { sendMessage: async () => ({}) } } }),
    /message must contain/,
  );
});

test('agent-assisted Working Brain route is request-scoped and never globally selects', async () => {
  let input;
  const out = await find('atax_working_brain_route_agent').invoke(
    { request: 'Plan a new ATAX semantic router', mode: 'create_or_select' },
    null,
    null,
    { env: { __workingBrainAgentRouter: { route: async value => {
      input = value;
      return { action: 'create_working_brain', workingBrainDraft: { name: 'ATAX Semantic Routing', description: 'Semantic routing work' } };
    } } } },
  );
  assert.equal(input.mutateGlobalSelection, false);
  assert.equal(out.requestScoped, true);
  assert.equal(out.sessionScoped, true);
  assert.equal(out.mutateGlobalSelection, false);
  assert.equal(out.action, 'create_working_brain');
});

test('agent bridge fails closed when host adapter is missing; no spawn fallback exists', async () => {
  await assert.rejects(find('atax_agent_sessions_list').invoke({}, null, null, { env: {} }), /adapter is not configured/);
  assert.equal(agentBridgeTools.some(tool => /spawn|schedule/i.test(tool.name)), false);
});

test('agent bridge tool names are discoverable through the fixed seven-module registry', () => {
  assert.equal(ATAX_MODULES.length, 7);
  const brains = ATAX_MODULES.find(module => module.id === 'visions');
  const deployments = ATAX_MODULES.find(module => module.id === 'deployments');
  assert.ok(brains.toolPrefixes.includes('atax_working_brain_'));
  assert.ok(deployments.toolPrefixes.includes('atax_agent_'));
  assert.ok(agentBridgeTools.every(tool => tool.name === 'atax_working_brain_route_agent' || tool.name.startsWith('atax_agent_')));
});
