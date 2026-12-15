import test from 'node:test';
import assert from 'node:assert/strict';
import { configureGithubFmrlRun, fmrlPoolConstants } from './fmrl-pool.mjs';
import { resolveCiAccountIdentities } from './ci-allocator.mjs';
import { withPreemptiveGuidance } from './preemptive-guidance.mjs';
import { createWorkingBrainSessionService } from './working-brain-session-service.mjs';
import { DEFAULT_NODE_TIMEOUT_MS } from '../../shared/capability-workflow-contract.mjs';

test('DEFAULT_NODE_TIMEOUT_MS is raised to 30000ms for external CI/deploy orchestration', () => {
  assert.equal(DEFAULT_NODE_TIMEOUT_MS, 30_000);
});

test('POOL_WORKFLOW supports runner_os (ubuntu-latest / macos-15) and single FMRL_RUN_CONFIG secret', () => {
  assert.match(fmrlPoolConstants.POOL_WORKFLOW, /runner_os:/);
  assert.match(fmrlPoolConstants.POOL_WORKFLOW, /macos-15/);
  assert.match(fmrlPoolConstants.POOL_WORKFLOW, /FMRL_RUN_CONFIG/);
});

test('configureGithubFmrlRun writes only 1 consolidated FMRL_RUN_CONFIG secret (<= 2 GitHub subrequests)', async () => {
  const secretCalls = [];
  const rpcCalls = [];
  const db = {
    rpc: async (name, params) => {
      rpcCalls.push({ name, params });
      return { ok: true };
    },
  };
  await configureGithubFmrlRun({
    db,
    fetcher: async () => {
      throw new Error('unexpected direct fetch');
    },
    selected: { alias: 'SUNILGOVINDA', token: 'ghp_testtoken1234567890' },
    pool: {
      pool_id: 'pool-1',
      repository_full_name: 'dinilsdesktopapps/FMRL-POOL-TEST',
      source_repository: 'dinilsdesktopapps/atax-remote-macos',
    },
    requestId: '11111111-1111-4111-8111-111111111111',
    repository: 'dinilsdesktopapps/atax-remote-macos',
    ref: 'd5ba05a63d24bd18d4d260360fb860c6efa7dad7',
    event: 'workflow_dispatch',
    workflow: 'build-and-publish-release.yml',
    mode: 'workflow',
    branch: 'main',
    secretWriter: async (_fetcher, repo, _token, name, value) => {
      secretCalls.push({ repo, name, value });
    },
  });
  assert.equal(secretCalls.length, 1);
  assert.equal(secretCalls[0].name, 'FMRL_RUN_CONFIG');
  const parsed = JSON.parse(secretCalls[0].value);
  assert.equal(parsed.repository, 'dinilsdesktopapps/atax-remote-macos');
  assert.equal(parsed.workflow, 'build-and-publish-release.yml');
  assert.equal(rpcCalls[0].name, 'atax_fmrl_run_register_v1');
});

test('resolveCiAccountIdentities isolates one rejecting/hanging probe via Promise.allSettled', async () => {
  const accounts = [
    { provider: 'github', alias: 'A', token: 'tok-a', enabled: true },
    { provider: 'circleci', alias: 'B', token: 'tok-b', enabled: true },
  ];
  const resolved = await resolveCiAccountIdentities(accounts, {
    probeFn: async (acc) => {
      if (acc.alias === 'A') throw new Error('network timeout');
      return { ok: true, authVerified: true, verifiedIdentity: 'user-b' };
    },
  });
  assert.equal(resolved.length, 2);
  assert.equal(resolved[0].health.state, 'unhealthy');
  assert.equal(resolved[1].health.state, 'healthy');
  assert.equal(resolved[1].verifiedIdentity, 'user-b');
});

test('atax_session_brain_select strips tagDeltas64, warpPairs, and definition by default', async () => {
  const svc = createWorkingBrainSessionService({
    listWorkingBrains: () => [{ id: 'wb-1', name: 'Test' }],
    createWorkingBrain: () => ({ id: 'wb-1', name: 'Test' }),
    getSessionBinding: async () => null,
    saveSessionBinding: async () => ({ ok: true }),
    getWorkingBrain: () => ({
      id: 'wb-1',
      name: 'Test',
      distortion: { tagCount: 2, tagDeltas64: { a: [1, 2, 3] }, warpPairs: [{ a: 1 }] },
      definition: { huge: true },
    }),
  });
  const res = await svc.select({
    principal: { id: 'user-1' },
    sessionId: 'sess-1',
    workingBrainId: 'wb-1',
    db: {},
  });
  assert.equal(res.selected, true);
  assert.equal(res.working_brain.definition, undefined);
  assert.equal(res.working_brain.distortion.tagDeltas64, undefined);
  assert.equal(res.working_brain.distortion.warpPairs, undefined);
  assert.equal(res.working_brain.distortion.tagCount, 2);
});

test('withPreemptiveGuidance omits _cortex on high-frequency compute ops and does not map script exitCode=1 to 500', () => {
  const wrapped = withPreemptiveGuidance(
    'atax_compute_local_job_status',
    { jobId: 'ljob_123' },
    { status: 'failed', exitCode: 1, logs: [] },
    {
      cortexState: {
        workingBrain: { id: 'wb-1', name: 'Test', scopeKey: 'visions:working:wb-1', mounts: [] },
        workingBrains: [{ id: 'wb-1', name: 'Test' }],
        brains: [],
      },
    },
  );
  assert.equal(wrapped._cortex, null);
  assert.notEqual(wrapped._guidance?.modality, 'error_recovery_and_memory');
});

import { createCapabilityWorkflowService } from './capability-workflow-service.mjs';

test('capability workflows save with normalized tags and filter by tags/query on history_list', async () => {
  const svc = createCapabilityWorkflowService({
    getTools: () => [
      {
        name: 'atax_ci_inventory',
        description: 'Inspect CI inventory',
        scope: 'atax:read',
        inputSchema: { type: 'object', properties: {} },
        invoke: async () => ({ ok: true }),
      },
    ],
    invokeTool: async () => ({ structuredContent: { result: { ok: true } } }),
    canUseScope: () => true,
  });
  const principal = { id: 'owner-1', scopes: new Set(['atax:read', 'atax:write']) };
  const composed = await svc.composeWorkflow({
    db: null,
    principal,
    kind: 'temporary',
    name: 'macOS Release CI',
    tags: ['macOS', 'Release', 'ci'],
    definition: {
      nodes: [{ id: 'n1', kind: 'capability_endpoint', capabilityCategory: 'stock', capabilityId: 'atax-platform', endpointId: 'atax_ci_inventory', input: {} }],
      edges: [],
    },
  });
  assert.deepEqual(composed.tags, ['macos', 'release', 'ci']);

  const saved = await svc.saveWorkflow({
    db: null,
    principal,
    workflowId: composed.workflowId,
    tags: ['macos', 'release', 'fmrl'],
  });
  assert.equal(saved.kind, 'saved');
  assert.deepEqual(saved.tags, ['macos', 'release', 'fmrl']);

  const filtered = await svc.listWorkflowHistory({
    db: null,
    principal,
    kind: 'saved',
    tags: ['fmrl'],
  });
  assert.equal(filtered.count, 1);
  assert.equal(filtered.workflows[0].id, saved.workflowId);
  assert.deepEqual(filtered.workflows[0].tags, ['macos', 'release', 'fmrl']);
});

test('withPreemptiveGuidance nudges MCP clients to save temporary workflows with tags via atax_capabilities', () => {
  const wrapped = withPreemptiveGuidance(
    'atax_workflow_execute',
    { workflow_id: 'w_123' },
    { workflowId: 'w_123', kind: 'temporary', status: 'completed' },
    {
      cortexState: {
        workingBrain: { id: 'wb-1', name: 'Release', scopeKey: 'visions:working:wb-1', mounts: [] },
        workingBrains: [{ id: 'wb-1', name: 'Release' }],
        brains: [],
      },
    },
  );
  const saveAction = wrapped._cortex.brainActions.find((a) => a.action === 'save_capability_workflow');
  assert.ok(saveAction, 'Expected save_capability_workflow nudge');
  assert.equal(saveAction.suggestedCall.endpoint, 'atax_capabilities');
  assert.equal(saveAction.suggestedCall.operation, 'atax_workflow_save');
  assert.ok(Array.isArray(saveAction.suggestedCall.input.tags));
});
