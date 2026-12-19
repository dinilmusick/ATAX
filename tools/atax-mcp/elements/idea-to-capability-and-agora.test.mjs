import test from 'node:test';
import assert from 'node:assert/strict';
import { hydraTools } from './hydra-tools.mjs';
import { terraTools } from './terra-tools.mjs';
import { agoraApprovalTools } from './agora-approval-tools.mjs';

const findTool = (list, name) => {
  const match = list.find((t) => t.name === name);
  assert.ok(match, `Expected tool ${name}`);
  return match;
};

test('hydraTools use standard atax:read/atax:write scopes and accept 4-arg MCP invoke', async () => {
  for (const tool of hydraTools) {
    assert.ok(
      tool.scope === 'atax:read' || tool.scope === 'atax:write',
      `Expected ${tool.name} scope to be atax:read or atax:write, got ${tool.scope}`
    );
  }
  const overview = findTool(hydraTools, 'atax_hydra_overview');
  assert.equal(typeof overview.invoke, 'function');
  assert.equal(overview.invoke.length >= 2, true);
});

test('terraTools atax_terra_burrow_upsert exposes capability endpoint fields and forwards autoCapability', async () => {
  const calls = [];
  const runtimeCtx = {
    env: {
      __dispatchTerra: async (path, opts) => {
        calls.push({ path, opts });
        return {
          status: 201,
          body: {
            burrow: { id: 'burrow_calc', name: 'Pocket Calc', appUrl: 'https://pocket-calc.pages.dev' },
            autoCapability: {
              ok: true,
              capabilityId: 'cap_pocket_calc',
              endpointSlug: 'pocket-calc-api',
            },
          },
        };
      },
    },
  };
  const upsert = findTool(terraTools, 'atax_terra_burrow_upsert');
  assert.ok(upsert.inputSchema.properties.capabilityEndpointPath);
  assert.ok(upsert.inputSchema.properties.capabilityEndpointMethod);

  const res = await upsert.invoke(
    {
      name: 'Pocket Calc',
      appUrl: 'https://pocket-calc.pages.dev',
      capabilityEndpointPath: '/api/calculate',
      capabilityEndpointMethod: 'POST',
    },
    { isDb: true },
    { id: 'op' },
    runtimeCtx
  );
  assert.equal(res.ok, true);
  assert.equal(res.burrow.id, 'burrow_calc');
  assert.equal(res.autoCapability.capabilityId, 'cap_pocket_calc');
  assert.equal(calls.length, 1);
  assert.equal(calls[0].opts.body.capabilityEndpointPath, '/api/calculate');
});

test('agoraApprovalTools queues repo delete as pending without calling GitHub directly', async () => {
  const requests = [];
  const fakeDb = {
    request: async (path, init = {}) => {
      requests.push({ path, init });
      if (init.method === 'POST') {
        const parsed = typeof init.body === 'string' ? JSON.parse(init.body) : init.body;
        return [parsed];
      }
      if (path.includes('id=eq.')) {
        return [{ id: 'agap_test_1', status: 'pending', target_resource: 'dinilmusick/old-repo' }];
      }
      return [{ id: 'agap_test_1', status: 'pending', target_resource: 'dinilmusick/old-repo' }];
    },
  };

  const reqTool = findTool(agoraApprovalTools, 'atax_github_repository_delete_request');
  const queued = await reqTool.invoke(
    {
      repository: 'dinilmusick/old-repo',
      account: 'DINILMUSICK',
      reason: 'Cleanup before clean rebuild',
    },
    fakeDb,
    { id: 'operator' },
    {}
  );
  assert.equal(queued.ok, true);
  assert.equal(queued.status, 'pending');
  assert.equal(queued.requiresAgoraConfirmation, true);
  assert.equal(requests.length, 1);
  assert.equal(requests[0].path, 'agora_approval_requests');

  const statusTool = findTool(agoraApprovalTools, 'atax_agora_approval_status');
  const statusRes = await statusTool.invoke({ approval_id: 'agap_test_1' }, fakeDb, { id: 'operator' }, {});
  assert.equal(statusRes.ok, true);
  assert.equal(statusRes.status, 'pending');

  const listTool = findTool(agoraApprovalTools, 'atax_agora_approvals_list');
  const listRes = await listTool.invoke({ status: 'pending' }, fakeDb, { id: 'operator' }, {});
  assert.equal(listRes.ok, true);
  assert.equal(listRes.count, 1);
});
