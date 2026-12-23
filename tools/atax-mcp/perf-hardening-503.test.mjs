import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createHandler } from './worker.mjs';
import { createCapabilityWorkflowService } from './capability-workflow-service.mjs';
import { DUAL_MODALITY_INSTRUCTIONS } from './preemptive-guidance.mjs';

const token = 'test-perf-hardening-token-123456';
const tokenSha = createHash('sha256').update(token).digest('hex');

function makeEnv(extra = {}) {
  return {
    SUPABASE_URL: 'https://vcaerawuwffziufvpbvw.supabase.co',
    SUPABASE_SERVICE_ROLE_KEY: 'dummy-service-role-jwt',
    MCP_SHARED_TOKEN_SHA256: tokenSha,
    MCP_SHARED_SUBJECT: 'perf-operator',
    MCP_SHARED_SCOPES: 'atax:read atax:write',
    MCP_ALLOWED_ORIGINS: 'https://client.example',
    ...extra,
  };
}

test('Tip 5 & 7: DUAL_MODALITY_INSTRUCTIONS is compact (<2200 chars) and includes batching + re-read guidance', () => {
  assert.ok(DUAL_MODALITY_INSTRUCTIONS.length < 2200, `Expected <2200 chars, got ${DUAL_MODALITY_INSTRUCTIONS.length}`);
  assert.match(DUAL_MODALITY_INSTRUCTIONS, /Plan first\. Submit one multi-node workflow\. Run independent nodes in parallel\. Return only the final fields needed\./);
  assert.match(DUAL_MODALITY_INSTRUCTIONS, /Re-read a file before patching it\./);
});

test('Tip 7: _guidance, _cortex, and working_brain_guidance are omitted by default and included when verbose: true', async () => {
  const sessionBindings = new Map();
  const db = {
    rpc: async (name, params = {}) => {
      if (name === 'atax_working_brain_session_get_v1') {
        return sessionBindings.get(`${params.owner_subject_in}::${params.session_id_in}`) || null;
      }
      if (name === 'atax_working_brain_session_select_v1') {
        const b = { principal_id: params.owner_subject_in, session_id: params.session_id_in, working_brain_id: params.working_brain_id_in };
        sessionBindings.set(`${params.owner_subject_in}::${params.session_id_in}`, b);
        return b;
      }
      return {};
    },
    request: async () => [],
  };
  const handler = createHandler(globalThis.fetch, async (e) => ({ ...e, __ledgerDb: db }));
  const env = makeEnv();

  const call = async (args) => {
    const res = await handler(new Request('https://mcp.example/mcp', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        origin: 'https://client.example',
        authorization: `Bearer ${token}`,
        'mcp-session-id': 'sess-perf-1',
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'atax_workflow', arguments: args } }),
    }), env, { waitUntil() {} });
    assert.equal(res.status, 200);
    return (await res.json()).result;
  };

  // Default (non-verbose) omits _guidance and _cortex
  const compactRes = await call({ operation: 'operations.list' });
  assert.equal(compactRes.structuredContent._guidance, undefined);
  assert.equal(compactRes.structuredContent._cortex, undefined);
  const compactParsed = JSON.parse(compactRes.content[0].text);
  assert.equal(compactParsed._guidance, undefined);
  assert.equal(compactParsed._cortex, undefined);

  // Opt-in verbose: true restores _guidance
  const verboseRes = await call({ operation: 'operations.list', verbose: true });
  assert.ok(verboseRes.structuredContent._guidance, 'Expected _guidance when verbose: true');
});

test('Tip 6: Pre-flight node argument validation rejects missing required args with expectedSchemas before running', async () => {
  let invokeCount = 0;
  let dbWriteCount = 0;
  const strictTool = {
    name: 'atax_strict_read',
    scope: 'atax:read',
    description: 'Strict test tool',
    inputSchema: {
      type: 'object',
      required: ['repo', 'path'],
      properties: {
        repo: { type: 'string' },
        path: { type: 'string' },
        limit: { type: 'integer' },
      },
    },
  };
  const service = createCapabilityWorkflowService({
    getTools: () => [strictTool],
    invokeTool: async () => { invokeCount += 1; return { structuredContent: { result: { ok: true } } }; },
    canUseScope: () => true,
  });
  const db = {
    rpc: async () => { dbWriteCount += 1; return {}; },
    request: async () => { dbWriteCount += 1; return []; },
  };

  await assert.rejects(
    () => service.executeWorkflow({
      db,
      principal: { id: 'owner-1', scopes: ['atax:read'] },
      definition: {
        nodes: [{
          id: 'n1',
          kind: 'capability_endpoint',
          capabilityCategory: 'stock',
          capabilityId: 'atax-platform',
          endpointId: 'atax_strict_read',
          input: { repo: 'dinilmusick/ATAX' }, // missing required 'path'
        }],
        outputNodeId: 'n1',
      },
    }),
    (err) => {
      assert.equal(err.code, 'INVALID_NODE_ARGUMENTS');
      assert.ok(err.details?.expectedSchemas?.n1, 'Expected schema for n1');
      assert.deepEqual(err.details.expectedSchemas.n1.required, ['repo', 'path']);
      return true;
    }
  );
  assert.equal(invokeCount, 0, 'Node must not execute when pre-flight validation fails');
  assert.equal(dbWriteCount, 0, 'No DB writes should occur on pre-flight failure');
});

test('Tip 8: One-off read-only inline workflow runs skip Supabase persistence and return persisted: false', async () => {
  let dbCalls = 0;
  const readTool = {
    name: 'atax_readonly_ping',
    scope: 'atax:read',
    sideEffect: 'read',
    description: 'Read-only ping',
    inputSchema: { type: 'object', properties: { q: { type: 'string' } } },
  };
  const service = createCapabilityWorkflowService({
    getTools: () => [readTool],
    invokeTool: async (_name, input) => ({ structuredContent: { result: { pong: input.q || 'ok' } } }),
    canUseScope: () => true,
  });
  const db = {
    rpc: async () => { dbCalls += 1; return {}; },
    request: async () => { dbCalls += 1; return []; },
  };

  const receipt = await service.executeWorkflow({
    db,
    principal: { id: 'owner-1', scopes: ['atax:read'] },
    definition: {
      nodes: [{
        id: 'p1',
        kind: 'capability_endpoint',
        capabilityCategory: 'stock',
        capabilityId: 'atax-platform',
        endpointId: 'atax_readonly_ping',
        input: { q: 'fast' },
      }],
      outputNodeId: 'p1',
    },
  });
  assert.equal(receipt.status, 'completed');
  assert.equal(receipt.persisted, false);
  assert.equal(dbCalls, 0, 'One-off read-only inline run must perform zero Supabase DB writes');
});
