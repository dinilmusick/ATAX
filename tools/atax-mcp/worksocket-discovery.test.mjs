import { wrapHandlerWithWorkflowBridge } from './test-session-bootstrap.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';

import { CANONICAL_RPC_ALLOWLIST, assertAllowedRpc, openLedger } from './data-api-ledger.mjs';
import {
  NodeOrchestrator,
  isWorkSocketClaimable,
  reconcileGraphMetrics,
  discoverWorkSocketsProjection,
} from './node-orchestrator.mjs';
import { createHash } from 'node:crypto';
import { createHandler as _rawCreateHandler } from './worker.mjs';
const createHandler = (...args) => wrapHandlerWithWorkflowBridge(_rawCreateHandler(...args));
import { ensureTestWorkingBrainSession, createSessionBindingRpcHandler } from './test-session-bootstrap.mjs';

const TEST_TOKEN = 'test-token-1234567890-abcdef';
const VALID_ENV = {
  ATAX_SUPABASE_URL: 'https://testproject.supabase.co',
  ATAX_SUPABASE_SECRET_KEY: `sb_secret_${'0'.repeat(24)}`,
  ATAX_MCP_VERBOSE: 'true',
  MCP_SHARED_TOKEN_SHA256: createHash('sha256').update(TEST_TOKEN).digest('hex'),
  MCP_SHARED_SUBJECT: 'owner-1',
  MCP_SHARED_SCOPES: 'atax:read atax:write atax:verify',
  MCP_TOOL_SURFACE: 'modules',
};

test('Regression: atax_work_socket_discover_v1 and sibling WorkSocket RPCs are in CANONICAL_RPC_ALLOWLIST', async () => {
  const requiredRpcs = [
    'atax_work_socket_discover_v1',
    'atax_work_socket_upsert_v1',
    'atax_work_socket_set_intelligence_v1',
    'atax_decomposition_flow_upsert_v1',
    'atax_agent_quota_tick_v1',
    'atax_agent_hydrate_v1',
    'atax_agent_attach_best_v1',
    'atax_agent_attach_socket_v1',
    'atax_agent_complete_v1',
    'atax_agent_unbind_v1',
  ];
  for (const rpcName of requiredRpcs) {
    assert.ok(CANONICAL_RPC_ALLOWLIST.has(rpcName), `Expected ${rpcName} in CANONICAL_RPC_ALLOWLIST`);
    assert.doesNotThrow(() => assertAllowedRpc(rpcName));
  }

  const calledUrls = [];
  const mockFetcher = async (url) => {
    calledUrls.push(String(url));
    return new Response(JSON.stringify([]), { status: 200, headers: { 'content-type': 'application/json' } });
  };
  const db = await openLedger(VALID_ENV, mockFetcher);
  const res = await db.rpc('atax_work_socket_discover_v1', {
    socket_type_in: null,
    minimum_intelligence_in: 0,
    deadline_before_in: null,
    limit_in: 20,
  });
  assert.deepEqual(res, []);
  assert.ok(calledUrls.some((u) => u.includes('/rest/v1/rpc/atax_work_socket_discover_v1')));
});

test('Graph consistency: reconcileGraphMetrics fixes 3-vs-4 expired-lease readySocketsCount drift', async () => {
  const nowMs = Date.parse('2026-12-09T00:00:00.000Z');
  const nodes = [
    { id: 'n1', node_key: 't1', level: 'task', title: 'Ready 1', status: 'ready', updated_at: '2026-12-08T00:00:00Z' },
    { id: 'n2', node_key: 't2', level: 'task', title: 'Ready 2', status: 'ready', updated_at: '2026-12-08T01:00:00Z' },
    { id: 'n3', node_key: 't3', level: 'task', title: 'Ready 3', status: 'ready', updated_at: '2026-12-08T02:00:00Z' },
    {
      id: 'n4',
      node_key: 't4',
      level: 'task',
      title: 'Expired lease',
      status: 'in_progress',
      claimed_by: 'agent-old',
      claim_token: 'secret-token-xyz',
      claim_expires_at: '2026-12-06T13:57:08.715Z',
      updated_at: '2026-12-06T12:00:00Z',
    },
  ];
  // Simulate old SQL RPC that returned ready_sockets_count=3 while ready_sockets had 4 items
  const mockDb = {
    rpc: async (name) => {
      if (name === 'atax_work_node_query_graph_v1') {
        return {
          nodes,
          ready_sockets: nodes,
          metrics: { total_nodes: 4, visions: 0, goals: 0, tasks: 4, ready_sockets_count: 3, in_progress_count: 1 },
        };
      }
      return [];
    },
  };
  const orch = new NodeOrchestrator({ db: mockDb });
  const graph = await orch.queryGraph({ includeSockets: true });
  assert.equal(graph.readySockets.length, 4);
  assert.equal(graph.metrics.readySocketsCount, 4, 'readySocketsCount must equal readySockets.length');
  assert.equal(isWorkSocketClaimable(graph.readySockets[3], nowMs), true);
});

test('WorkSocket discovery projection enforces blockers, filters, claim redaction, and pagination', () => {
  const nowMs = Date.parse('2026-12-09T00:00:00.000Z');
  const graphNodes = [
    {
      id: 'dep-open',
      nodeKey: 'dep-open',
      level: 'task',
      title: 'Prerequisite schema migration',
      systemKey: 'fmrl',
      status: 'in_progress',
      claimedBy: 'other-agent',
      claimToken: 'super-secret-claim-token',
      claimExpiresAt: '2026-12-09T05:00:00.000Z',
      metadata: { priority: 'high', domainTags: ['fmrl', 'schema'] },
      updatedAt: '2026-12-08T10:00:00.000Z',
    },
    {
      id: 'blocked-task',
      nodeKey: 'blocked-task',
      level: 'task',
      title: 'Deploy Codespaces provider',
      systemKey: 'fmrl',
      status: 'ready',
      metadata: { priority: 'critical', dependencies: ['dep-open'], domainTags: ['fmrl', 'codespaces'] },
      updatedAt: '2026-12-08T11:00:00.000Z',
    },
    {
      id: 'ready-fmrl-1',
      nodeKey: 'ready-fmrl-1',
      level: 'task',
      title: 'Implement FMRL Codespaces OAuth',
      systemKey: 'fmrl',
      status: 'ready',
      metadata: { priority: 'high', domainTags: ['fmrl', 'codespaces', 'oauth'], minimumIntelligence: 70 },
      updatedAt: '2026-12-08T09:00:00.000Z',
    },
    {
      id: 'ready-atax-1',
      nodeKey: 'ready-atax-1',
      level: 'task',
      title: 'Repair WorkSocket discovery',
      systemKey: 'atax',
      status: 'ready',
      metadata: { priority: 'critical', domainTags: ['atax', 'mcp'], minimumIntelligence: 80 },
      updatedAt: '2026-12-08T08:00:00.000Z',
    },
  ];

  // Blocked task must NOT be claimable even though status='ready'
  const readyOnly = discoverWorkSocketsProjection({
    graphNodes,
    filters: { readyOnly: true },
    principal: { id: 'reader-agent', scopes: ['atax:read'] },
    nowMs,
  });
  assert.equal(readyOnly.total, 2);
  assert.equal(readyOnly.metrics.readySocketsCount, 2);
  assert.equal(readyOnly.metrics.blockedSocketsCount, 1);
  assert.deepEqual(readyOnly.sockets.map((s) => s.id), ['ready-atax-1', 'ready-fmrl-1']);

  // Filtering by systemKey & domain
  const fmrlOnly = discoverWorkSocketsProjection({
    graphNodes,
    filters: { systemKey: 'fmrl', domain: 'codespaces', status: 'all' },
    principal: { id: 'reader-agent', scopes: ['atax:read'] },
    nowMs,
  });
  assert.equal(fmrlOnly.total, 2);
  const blockedEntry = fmrlOnly.sockets.find((s) => s.id === 'blocked-task');
  assert.equal(blockedEntry.claimable, false);
  assert.equal(blockedEntry.isBlocked, true);
  assert.equal(blockedEntry.blockers.length, 1);

  // Claim-token redaction for non-admin/non-owner
  const inProgressView = discoverWorkSocketsProjection({
    graphNodes,
    filters: { status: 'in_progress' },
    principal: { id: 'reader-agent', scopes: ['atax:read'] },
    nowMs,
  });
  assert.equal(inProgressView.total, 1);
  assert.equal(inProgressView.sockets[0].claim.claimedBy, 'other-agent');
  assert.equal(inProgressView.sockets[0].claim.claimToken, undefined);

  // Pagination
  const page1 = discoverWorkSocketsProjection({ graphNodes, filters: { readyOnly: true, limit: 1, offset: 0 }, nowMs });
  assert.equal(page1.sockets.length, 1);
  assert.equal(page1.hasMore, true);
  assert.equal(page1.nextOffset, 1);
  const page2 = discoverWorkSocketsProjection({ graphNodes, filters: { readyOnly: true, limit: 1, offset: 1 }, nowMs });
  assert.equal(page2.sockets.length, 1);
  assert.equal(page2.hasMore, false);
  assert.equal(page2.nextOffset, null);
});

test('MCP atax_module_worksockets executes atax_work_socket_discover end-to-end without Invalid canonical RPC', async () => {
  const mockFetcher = async (url) => {
    const u = String(url);
    if (u.includes('/rpc/atax_work_socket_discover_v1')) {
      return new Response(JSON.stringify([
        {
          socket_type: 'task',
          socket_id: 'sock-1',
          status: 'ready',
          intelligence_requirement: { minimum: 60 },
          metadata: { title: 'Test Ready Socket', systemKey: 'atax', priority: 'high' },
          updated_at: '2026-12-08T12:00:00.000Z',
        },
      ]), { status: 200, headers: { 'content-type': 'application/json' } });
    }
    if (u.includes('/rpc/atax_work_node_query_graph_v1')) {
      return new Response(JSON.stringify({
        nodes: [],
        ready_sockets: [],
        metrics: { total_nodes: 0, ready_sockets_count: 0 },
      }), { status: 200, headers: { 'content-type': 'application/json' } });
    }
    return new Response(JSON.stringify({}), { status: 200, headers: { 'content-type': 'application/json' } });
  };

  const handleSessionRpc = createSessionBindingRpcHandler();
  const wrappedFetcher = async (url, opts = {}) => {
    const u = String(url);
    if (u.includes('/rpc/atax_working_brain_session_')) {
      const rpcName = u.split('/rpc/')[1].split('?')[0];
      const body = opts?.body ? JSON.parse(opts.body) : {};
      return new Response(JSON.stringify(handleSessionRpc(rpcName, body).value), { status: 200, headers: { 'content-type': 'application/json' } });
    }
    return mockFetcher(url, opts);
  };
  const handler = createHandler(wrappedFetcher, async (env) => ({ ...env, __ledgerDb: await openLedger(env, wrappedFetcher) }));
  await ensureTestWorkingBrainSession(handler, VALID_ENV, { token: TEST_TOKEN, sessionId: 'ws-discover-session', workspaceName: 'WorkSocket Discover Workspace', url: 'https://atax-mcp.example.com/mcp' });
  const req = new Request('https://atax-mcp.example.com/mcp', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      authorization: `Bearer ${TEST_TOKEN}`,
      'Mcp-Session-Id': 'ws-discover-session',
    },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: {
        name: 'atax_module_brains',
        arguments: {
          operation: 'atax_work_socket_discover',
          input: { limit: 10 },
        },
      },
    }),
  });
  const res = await handler(req, VALID_ENV);
  const body = await res.json();
  assert.equal(body.result.isError, undefined, `Unexpected error: ${JSON.stringify(body.result)}`);
  const payload = JSON.parse(body.result.content[0].text);
  assert.equal(payload.total, 1);
  assert.equal(payload.sockets[0].socketId, 'sock-1');
  assert.equal(payload.sockets[0].claimable, true);
  assert.equal(payload.metrics.readySocketsCount, 1);
  assert.match(payload._guidance.systemNotice, /1 ready socket\(s\)/);
});
