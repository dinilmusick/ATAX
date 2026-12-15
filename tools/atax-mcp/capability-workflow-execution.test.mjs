import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import {
  TEMPORARY_WORKFLOW_RETENTION_MS,
  adaptLegacyTaskGraphToWorkflow,
  boundPayloadForCheckpoint,
  containsEmbeddedCredentials,
  isCompactRunId,
  isCompactWorkflowId,
  validateWorkflowDefinition,
} from '../../shared/capability-workflow-contract.mjs';
import {
  createCapabilityWorkflowService,
  createWorkflowPersistenceStore,
} from './capability-workflow-service.mjs';
import { createHandler as createRuntimeHandler } from './worker.mjs';

function makeTestService(options = {}) {
  const store = createWorkflowPersistenceStore();
  const invokedTools = [];
  const invokedCustom = [];

  const tools = [
    {
      name: 'atax_query_graph',
      description: 'Query canonical WorkNode graph',
      scope: 'atax:read',
      inputSchema: { type: 'object', properties: { filter: { type: 'string' } } },
    },
    {
      name: 'atax_github_file_get',
      description: 'Fetch a GitHub file',
      scope: 'atax:github:read',
      inputSchema: { type: 'object', properties: { repo: { type: 'string' }, path: { type: 'string' } }, required: ['repo', 'path'] },
    },
    {
      name: 'atax_github_file_put',
      description: 'Write a GitHub file',
      scope: 'atax:github:write',
      confirmationRequired: true,
      inputSchema: { type: 'object', properties: { repo: { type: 'string' }, content: { type: 'string' } }, required: ['repo'] },
    },
  ];

  const customCapabilities = options.customCapabilities || [
    {
      id: 'cap-formatter',
      slug: 'text-formatter',
      category: 'custom',
      name: 'Text Formatter',
      description: 'Custom text transformation capability',
      status: 'active',
      endpoints: [
        {
          id: 'ep-summarize',
          slug: 'summarize',
          capabilityId: 'cap-formatter',
          capabilitySlug: 'text-formatter',
          category: 'custom',
          name: 'Summarize Text',
          description: 'Summarizes upstream document payload',
          scope: 'atax:write',
          sideEffect: 'read',
          confirmationRequired: false,
          status: 'active',
          executionKind: 'api',
          inputSchema: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'] },
        },
        {
          id: 'ep-deploy',
          slug: 'deploy-prod',
          capabilityId: 'cap-formatter',
          capabilitySlug: 'text-formatter',
          category: 'custom',
          name: 'Deploy Production',
          description: 'Side-effecting deployment endpoint',
          scope: 'atax:write',
          sideEffect: 'write',
          confirmationRequired: true,
          status: 'active',
          executionKind: 'api',
          inputSchema: { type: 'object', properties: { target: { type: 'string' } } },
        },
      ],
    },
  ];

  const service = createCapabilityWorkflowService({
    store,
    getTools: () => tools,
    canUseScope: (principal, scope) => {
      if (!scope) return true;
      const scopes = principal?.scopes instanceof Set ? principal.scopes : new Set(principal?.scopes || []);
      return scopes.has(scope);
    },
    listCustomCapabilities: async () => customCapabilities,
    invokeTool: async (name, input, principal, _env, _fetcher, opts) => {
      invokedTools.push({ name, input, principalId: principal.id, internal: opts?.internalWorkflowExecution });
      if (name === 'atax_github_file_get') {
        return {
          structuredContent: {
            result: {
              repo: input.repo,
              path: input.path,
              rawBody: 'LARGE_INTERMEDIATE_DOCUMENT_PAYLOAD_' + 'x'.repeat(2000),
              api_key: 'sk-supersecret12345678901234567890',
            },
          },
        };
      }
      if (name === 'atax_github_file_put') {
        return { structuredContent: { result: { written: true, repo: input.repo } } };
      }
      return { structuredContent: { result: { ok: true, name, input } } };
    },
    invokeCustomEndpoint: async ({ capabilityId, endpointId, input, principal }) => {
      invokedCustom.push({ capabilityId, endpointId, input, principalId: principal.id });
      if (endpointId === 'summarize') {
        const text = String(input.text || '');
        return {
          summary: `Summarized(${text.length} chars)`,
          hasLargePrefix: text.startsWith('LARGE_INTERMEDIATE_DOCUMENT_PAYLOAD_'),
        };
      }
      if (endpointId === 'deploy-prod') {
        return { deployed: true, target: input.target || 'prod' };
      }
      return { ok: true };
    },
  });

  return { service, store, invokedTools, invokedCustom };
}

const fullPrincipal = (id = 'principal-alice') => ({
  id,
  scopes: new Set(['atax:read', 'atax:write', 'atax:github:read', 'atax:github:write']),
});

test('Stock and Custom Capability discovery exposes only stock/custom categories without module taxonomy', async () => {
  const { service } = makeTestService();
  const discovered = await service.discoverCapabilities({
    db: null,
    principal: fullPrincipal(),
    category: 'all',
  });

  assert.deepEqual(discovered.categories, ['stock', 'custom']);
  assert.ok(discovered.capabilities.some((c) => c.category === 'stock' && c.slug === 'atax-platform'));
  assert.ok(discovered.capabilities.some((c) => c.category === 'custom' && c.slug === 'text-formatter'));
  assert.ok(discovered.capabilities.every((c) => c.category === 'stock' || c.category === 'custom'));

  // Targeted lookup includes full inputSchema
  const targeted = await service.discoverCapabilities({
    db: null,
    principal: fullPrincipal(),
    capabilityId: 'text-formatter',
  });
  assert.equal(targeted.count, 1);
  assert.ok(targeted.capabilities[0].endpoints[0].inputSchema.properties.text);
});

test('Workflow executes mixed Stock + Custom endpoints server-side, wires outputs internally, and returns bounded receipt', async () => {
  const { service, invokedTools, invokedCustom } = makeTestService();
  const alice = fullPrincipal('principal-alice');

  const composed = await service.composeWorkflow({
    db: null,
    principal: alice,
    name: 'Read Repo & Summarize',
    definition: {
      nodes: [
        {
          id: 'fetch_doc',
          kind: 'capability_endpoint',
          capabilityCategory: 'stock',
          capabilityId: 'atax-platform',
          endpointId: 'atax_github_file_get',
          input: { repo: '$inputs.repo', path: 'README.md' },
          checkpoints: { output: true },
        },
        {
          id: 'summarize_doc',
          kind: 'capability_endpoint',
          capabilityCategory: 'custom',
          capabilityId: 'text-formatter',
          endpointId: 'summarize',
          inputBindings: {
            text: { fromNode: 'fetch_doc', path: 'rawBody' },
          },
          checkpoints: { input: false, output: false },
        },
      ],
      edges: [{ source: 'fetch_doc', target: 'summarize_doc' }],
      outputNodeId: 'summarize_doc',
    },
  });

  assert.equal(isCompactWorkflowId(composed.workflowId), true);
  assert.equal(composed.kind, 'temporary');
  assert.equal(composed.revision, 1);

  const receipt = await service.executeWorkflow({
    db: null,
    principal: alice,
    workflowId: composed.workflowId,
    inputs: { repo: 'dinilmusick/ATAX' },
  });

  assert.equal(receipt.status, 'completed');
  assert.equal(isCompactRunId(receipt.runId), true);
  assert.equal(receipt.workflowId, composed.workflowId);
  assert.equal(receipt.workflowRevision, 1);
  assert.equal(receipt.steps.length, 2);

  // Verify upstream output was passed directly to downstream input server-side
  assert.equal(invokedTools.length, 1);
  assert.equal(invokedCustom.length, 1);
  assert.equal(receipt.finalOutputSummary.hasLargePrefix, true);

  // Verify default receipt does NOT inline the raw 2000-char intermediate payload or secret
  const receiptJson = JSON.stringify(receipt);
  assert.ok(!receiptJson.includes('LARGE_INTERMEDIATE_DOCUMENT_PAYLOAD_'));
  assert.ok(!receiptJson.includes('sk-supersecret'));

  // Only opt-in checkpoint (fetch_doc output) was recorded
  assert.equal(receipt.checkpoints.length, 1);
  assert.equal(receipt.checkpoints[0].nodeId, 'fetch_doc');
  assert.equal(receipt.checkpoints[0].phase, 'output');
  assert.equal(receipt.checkpoints[0].redacted, true);

  // Explicit checkpoint retrieval returns redacted payload
  const cp = await service.getCheckpoint({
    db: null,
    principal: alice,
    workflowId: composed.workflowId,
    runId: receipt.runId,
    nodeId: 'fetch_doc',
    phase: 'output',
  });
  assert.equal(cp.redacted, true);
  assert.equal(cp.payload.api_key, '[REDACTED]');
  assert.equal(cp.payload.repo, 'dinilmusick/ATAX');

  // Non-declared checkpoint is not recorded
  await assert.rejects(
    () =>
      service.getCheckpoint({
        db: null,
        principal: alice,
        workflowId: composed.workflowId,
        runId: receipt.runId,
        nodeId: 'summarize_doc',
        phase: 'output',
      }),
    /Checkpoint not found/
  );
});

test('Edit increments revision, rerun creates new append-only run ID, and save promotes to durable workflow', async () => {
  const { service } = makeTestService();
  const alice = fullPrincipal('principal-alice');

  const composed = await service.composeWorkflow({
    db: null,
    principal: alice,
    name: 'Editable Flow',
    definition: {
      nodes: [
        {
          id: 'step1',
          kind: 'capability_endpoint',
          capabilityCategory: 'stock',
          capabilityId: 'atax-brains',
          endpointId: 'atax_query_graph',
          input: { filter: 'v1' },
        },
      ],
      edges: [],
    },
  });

  const run1 = await service.executeWorkflow({ db: null, principal: alice, workflowId: composed.workflowId });
  assert.equal(run1.workflowRevision, 1);

  const edited = await service.editWorkflow({
    db: null,
    principal: alice,
    workflowId: composed.workflowId,
    patch: {
      nodes: [
        {
          id: 'step1',
          kind: 'capability_endpoint',
          capabilityCategory: 'stock',
          capabilityId: 'atax-brains',
          endpointId: 'atax_query_graph',
          input: { filter: 'v2' },
          checkpoints: { output: true },
        },
      ],
    },
  });
  assert.equal(edited.workflowId, composed.workflowId);
  assert.equal(edited.revision, 2);

  const run2 = await service.rerunWorkflow({ db: null, principal: alice, workflowId: composed.workflowId });
  assert.notEqual(run2.runId, run1.runId);
  assert.equal(run2.workflowRevision, 2);

  // Inspect preserves both runs in append-only history
  const inspected = await service.inspectWorkflow({ db: null, principal: alice, workflowId: composed.workflowId });
  assert.equal(inspected.revision, 2);
  assert.equal(inspected.runs.length, 2);
  assert.deepEqual(
    inspected.runs.map((r) => r.workflowRevision).sort(),
    [1, 2]
  );

  // Promote to Saved Workflow using same canonical schema
  const saved = await service.saveWorkflow({
    db: null,
    principal: alice,
    workflowId: composed.workflowId,
    name: 'Reusable Graph Query',
    slug: 'reusable-graph-query',
  });
  assert.equal(saved.kind, 'saved');
  assert.equal(saved.expiresAt, null);
  assert.equal(saved.promotedFromWorkflowId, composed.workflowId);
});

test('24-hour deterministic expiry blocks reads/runs/checkpoints and cleanup purges expired workflows', async () => {
  const { service } = makeTestService();
  const alice = fullPrincipal('principal-alice');
  const t0 = Date.parse('2026-12-15T00:00:00.000Z');

  const composed = await service.composeWorkflow({
    db: null,
    principal: alice,
    nowMs: t0,
    definition: {
      nodes: [
        {
          id: 'n1',
          kind: 'capability_endpoint',
          capabilityCategory: 'stock',
          capabilityId: 'atax-brains',
          endpointId: 'atax_query_graph',
          checkpoints: { output: true },
        },
      ],
      edges: [],
    },
  });

  const run = await service.executeWorkflow({ db: null, principal: alice, workflowId: composed.workflowId, nowMs: t0 + 1000 });
  assert.equal(run.status, 'completed');

  const after24h = t0 + TEMPORARY_WORKFLOW_RETENTION_MS;
  await assert.rejects(
    () => service.inspectWorkflow({ db: null, principal: alice, workflowId: composed.workflowId, nowMs: after24h }),
    /expired/i
  );
  await assert.rejects(
    () => service.getCheckpoint({ db: null, principal: alice, workflowId: composed.workflowId, runId: run.runId, nodeId: 'n1', phase: 'output', nowMs: after24h }),
    /expired/i
  );

  const history = await service.listWorkflowHistory({ db: null, principal: alice, nowMs: after24h });
  assert.equal(history.count, 0);

  const cleaned = await service.cleanupExpiredWorkflows({ db: null, principal: alice, nowMs: after24h });
  assert.equal(cleaned.deletedWorkflows, 1);
});

test('Multi-agent concurrency and principal authorization isolate independent workflows', async () => {
  const { service } = makeTestService();
  const alice = fullPrincipal('principal-alice');
  const bob = fullPrincipal('principal-bob');

  const [wfA, wfB] = await Promise.all([
    service.composeWorkflow({
      db: null,
      principal: alice,
      name: 'Alice Workflow',
      definition: {
        nodes: [{ id: 'a1', kind: 'capability_endpoint', capabilityCategory: 'stock', capabilityId: 'atax-brains', endpointId: 'atax_query_graph', checkpoints: { output: true } }],
        edges: [],
      },
    }),
    service.composeWorkflow({
      db: null,
      principal: bob,
      name: 'Bob Workflow',
      definition: {
        nodes: [{ id: 'b1', kind: 'capability_endpoint', capabilityCategory: 'stock', capabilityId: 'atax-brains', endpointId: 'atax_query_graph', checkpoints: { output: true } }],
        edges: [],
      },
    }),
  ]);

  assert.notEqual(wfA.workflowId, wfB.workflowId);

  const [runA, runB] = await Promise.all([
    service.executeWorkflow({ db: null, principal: alice, workflowId: wfA.workflowId }),
    service.executeWorkflow({ db: null, principal: bob, workflowId: wfB.workflowId }),
  ]);
  assert.equal(runA.status, 'completed');
  assert.equal(runB.status, 'completed');

  // Bob cannot inspect, edit, execute, or read checkpoints of Alice's workflow even with exact IDs
  await assert.rejects(() => service.inspectWorkflow({ db: null, principal: bob, workflowId: wfA.workflowId }), /authorization/i);
  await assert.rejects(() => service.executeWorkflow({ db: null, principal: bob, workflowId: wfA.workflowId }), /authorization/i);
  await assert.rejects(
    () => service.getCheckpoint({ db: null, principal: bob, workflowId: wfA.workflowId, runId: runA.runId, nodeId: 'a1', phase: 'output' }),
    /authorization/i
  );
});

test('Validation rejects cycles, embedded credentials, and enforces confirmation requirements without side effects', async () => {
  const { service, invokedCustom } = makeTestService();
  const alice = fullPrincipal('principal-alice');

  // Cycle detection
  const cyclic = validateWorkflowDefinition({
    nodes: [
      { id: 'a', kind: 'capability_endpoint', capabilityCategory: 'stock', capabilityId: 'atax-brains', endpointId: 'atax_query_graph' },
      { id: 'b', kind: 'capability_endpoint', capabilityCategory: 'stock', capabilityId: 'atax-brains', endpointId: 'atax_query_graph' },
    ],
    edges: [
      { source: 'a', target: 'b' },
      { source: 'b', target: 'a' },
    ],
  });
  assert.equal(cyclic.valid, false);
  assert.ok(cyclic.errors.some((e) => /cycle/i.test(e)));

  // Embedded credentials rejected
  assert.equal(containsEmbeddedCredentials({ api_key: ['sk', '123456789012345678901234'].join('-') }), true);
  assert.equal(containsEmbeddedCredentials({ auth_reference: 'vault://github/default' }), false);

  await assert.rejects(
    () =>
      service.composeWorkflow({
        db: null,
        principal: alice,
        definition: {
          nodes: [
            {
              id: 'bad',
              kind: 'capability_endpoint',
              capabilityCategory: 'stock',
              capabilityId: 'atax-brains',
              endpointId: 'atax_query_graph',
              input: { token: ['ghp', '123456789012345678901234567890123456'].join('_') },
            },
          ],
          edges: [],
        },
      }),
    /credentials/i
  );

  // Oversized checkpoint payload is bounded
  const bounded = boundPayloadForCheckpoint({ big: 'A'.repeat(40000) }, 1024);
  assert.equal(bounded.truncated, true);
  assert.ok(bounded.sizeBytes <= 1024);

  // Confirmation-required endpoint blocks without executing side effect
  const composed = await service.composeWorkflow({
    db: null,
    principal: alice,
    definition: {
      nodes: [
        {
          id: 'deploy',
          kind: 'capability_endpoint',
          capabilityCategory: 'custom',
          capabilityId: 'text-formatter',
          endpointId: 'deploy-prod',
          input: { target: 'production' },
        },
      ],
      edges: [],
    },
  });
  const blocked = await service.executeWorkflow({
    db: null,
    principal: alice,
    workflowId: composed.workflowId,
    confirmed: false,
  });
  assert.equal(blocked.status, 'blocked');
  assert.equal(blocked.failure.code, 'CONFIRMATION_REQUIRED');
  assert.equal(invokedCustom.length, 0);

  // With confirmed: true, executes cleanly
  const confirmedRun = await service.executeWorkflow({
    db: null,
    principal: alice,
    workflowId: composed.workflowId,
    confirmed: true,
  });
  assert.equal(confirmedRun.status, 'completed');
  assert.equal(invokedCustom.length, 1);
});

test('MCP enforcement: unified workflow surface hides and rejects isolated capability and legacy module calls with zero side effects', async () => {
  const token = 'workflow-surface-test-token-1234567890';
  const tokenSha = createHash('sha256').update(token).digest('hex');
  const upstreamCalls = [];
  const fetcher = async (url, options) => {
    upstreamCalls.push({ url, options });
    return Response.json({ ok: true });
  };
  const sessionBindings = new Map();
  const ledger = {
    rpc: async (name, params = {}) => {
      if (name === 'atax_working_brain_session_get_v1') {
        return sessionBindings.get(`${params.owner_subject_in}::${params.session_id_in}`) || null;
      }
      if (name === 'atax_working_brain_session_select_v1') {
        const b = { principal_id: params.owner_subject_in, session_id: params.session_id_in, working_brain_id: params.working_brain_id_in };
        sessionBindings.set(`${params.owner_subject_in}::${params.session_id_in}`, b);
        return b;
      }
      return { ok: true, rpc: name };
    },
    request: async () => [],
  };

  const handler = createRuntimeHandler(fetcher, async (e) => ({ ...e, __ledgerDb: ledger }));
  const workflowEnv = {
    SUPABASE_URL: 'https://vcaerawuwffziufvpbvw.supabase.co',
    SUPABASE_SERVICE_ROLE_KEY: 'dummy-service-role-jwt',
    MCP_SHARED_TOKEN_SHA256: tokenSha,
    MCP_SHARED_SUBJECT: 'workflow-agent-1',
    MCP_OWNER_SUBJECT: 'workflow-agent-1',
    MCP_SHARED_SCOPES: 'atax:read atax:write atax:github:write',
    MCP_TOOL_SURFACE: 'workflows',
  };

  const postMcp = async (method, params = {}, envOverride = workflowEnv) => {
    const res = await handler(
      new Request('https://atax.example/mcp', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer ' + token,
          'Mcp-Session-Id': 'wf-enforce-session',
        },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
      }),
      envOverride
    );
    return res.json();
  };

  const listed = await postMcp('tools/list');
  const toolNames = listed.result.tools.map((t) => t.name);

  // Unified workflow + discovery + control-plane tools are exposed
  assert.ok(toolNames.includes('atax_capabilities_discover'));
  assert.ok(toolNames.includes('atax_workflow_compose'));
  assert.ok(toolNames.includes('atax_workflow_execute'));
  assert.ok(toolNames.includes('atax_workflow_checkpoint_get'));
  assert.ok(toolNames.includes('atax_claim_socket'));
  assert.ok(toolNames.includes('atax_session_brain_select'));

  // Individual capability endpoints & legacy module wrappers are NOT exposed
  assert.ok(!toolNames.some((n) => n.startsWith('atax_module_')));
  assert.ok(!toolNames.includes('atax_capability_endpoint_invoke'));
  assert.ok(!toolNames.includes('atax_github_file_put'));
  assert.ok(!toolNames.includes('atax_code_execution_run'));

  // Negative tests: direct isolated capability calls & legacy module wrappers are rejected with ZERO side effects
  for (const forbidden of ['atax_capability_endpoint_invoke', 'atax_github_file_put', 'atax_module_settings', 'atax_module_skills']) {
    const res = await postMcp('tools/call', { name: forbidden, arguments: {} });
    assert.equal(res.result.isError, true, `Expected ${forbidden} to be rejected`);
    assert.match(res.result.content[0].text, /WORKFLOW_ONLY_EXECUTION_REQUIRED/);
  }
  assert.equal(upstreamCalls.length, 0);

  // Even on modules compatibility surface, atax_capability_endpoint_invoke is blocked
  const modEnv = { ...workflowEnv, MCP_TOOL_SURFACE: 'modules' };
  await postMcp('tools/call', {
    name: 'atax_module_visions',
    arguments: { operation: 'atax_session_brain_select', input: { create: { name: 'Test Brain' } } },
  }, modEnv);
  const directEndpointViaModule = await postMcp('tools/call', {
    name: 'atax_module_skills',
    arguments: { operation: 'atax_capability_endpoint_invoke', input: { capability: 'x', endpoint: 'y' } },
  }, modEnv);
  assert.equal(directEndpointViaModule.result.isError, true);
  assert.match(directEndpointViaModule.result.content[0].text, /WORKFLOW_ONLY_EXECUTION_REQUIRED/);
});

test('Legacy Task graph compatibility adapter produces canonical task Capability Workflow', () => {
  const adapted = adaptLegacyTaskGraphToWorkflow({
    task: { id: 'task-42', readableKey: 'TASK-42', title: 'Ship Release' },
    attachedCapabilities: [
      { id: 'cap-1', kind: 'capability', slug: 'github', endpointSlug: 'create-pr', title: 'Create PR' },
    ],
    scriptNodes: [{ id: 'sc-1', title: 'Format Notes', code: 'return input;' }],
    evalNodes: [{ id: 'ev-1', title: 'Task Evaluator Gate', evaluatorScript: 'nonempty' }],
    edges: [
      { id: 'e1', source: 'cap-1', target: 'sc-1' },
      { id: 'e2', source: 'sc-1', target: 'ev-1' },
    ],
  });

  assert.equal(adapted.kind, 'task');
  assert.equal(adapted.taskId, 'task-42');
  assert.equal(adapted.nodes.length, 3);
  assert.equal(adapted.edges.length, 2);

  const validation = validateWorkflowDefinition(adapted);
  assert.equal(validation.valid, true);
  assert.deepEqual(validation.topologicalOrder, ['cap-1', 'sc-1', 'ev-1']);
});
