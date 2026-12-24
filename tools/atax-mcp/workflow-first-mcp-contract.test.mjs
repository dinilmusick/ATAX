import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { createHash } from 'node:crypto';
import { createHandler, TOOLS } from './worker.mjs';
import { PUBLIC_MCP_TOOL_NAMES, PUBLIC_MCP_WORKFLOW_TOOL_NAME, SINGLE_MCP_WORKFLOW_OPERATIONS, SINGLE_MCP_EXTENDED_OPERATIONS } from '../../shared/techne-workflow-contract.mjs';
import { DUAL_MODALITY_INSTRUCTIONS } from './preemptive-guidance.mjs';
import {
  WORKFLOW_NODE_KINDS,
  BRAIN_CONTEXT_NODE_OPERATIONS,
  MAX_WORKFLOW_NODES,
  MAX_WORKFLOW_EDGES,
  MAX_WORKFLOW_FAN_OUT,
  MAX_SUBWORKFLOW_DEPTH,
  MAX_CHECKPOINT_BYTES,
  TEMPORARY_WORKFLOW_RETENTION_MS,
} from '../../shared/capability-workflow-contract.mjs';
import { HYDRA_DRIVE_OPERATIONS } from '../../shared/elements/hydra/contract.mjs';
import { FERNA_FURNACE_NODE_OPERATIONS } from '../../shared/elements/ferna/contract.mjs';
import { TERRA_BURROW_NODE_OPERATIONS } from '../../shared/elements/terra/contract.mjs';
import { DIRECT_CAPABILITY_EXECUTION_DENIED_TOOLS, STOCK_CAPABILITY_GROUPS } from '../../shared/stock-capabilities.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '../..');

function makeTestWorker() {
  const token = 'test-workflow-first-contract-token';
  const sessionBindings = new Map();
  const ledger = {
    rpc: async (name, params = {}) => {
      if (name === 'atax_working_brain_session_get_v1') {
        return sessionBindings.get(`${params.owner_subject_in}::${params.session_id_in}`) || null;
      }
      if (name === 'atax_working_brain_session_select_v1') {
        const binding = {
          principal_id: params.owner_subject_in,
          session_id: params.session_id_in,
          working_brain_id: params.working_brain_id_in,
        };
        sessionBindings.set(`${params.owner_subject_in}::${params.session_id_in}`, binding);
        return binding;
      }
      if (name === 'atax_mcp_workflow_checkpoint_put_v1') {
        const cp = params.payload;
        sessionBindings.set(`cp::${cp.workflowId}::${cp.runId}::${cp.nodeId}::${cp.phase}`, structuredClone(cp));
        return cp;
      }
      if (name === 'atax_mcp_workflow_checkpoint_get_v1') {
        return sessionBindings.get(`cp::${params.workflow_id_in}::${params.run_id_in}::${params.node_id_in}::${params.phase_in}`) || null;
      }
      return { ok: true };
    },
    request: async () => [],
  };
  const env = {
    SUPABASE_URL: 'https://example.supabase.co',
    SUPABASE_SERVICE_ROLE_KEY: 'dummy-service-role-jwt',
    MCP_SHARED_TOKEN_SHA256: createHash('sha256').update(token).digest('hex'),
    MCP_SHARED_SUBJECT: 'owner-contract-test',
    MCP_OWNER_SUBJECT: 'owner-contract-test',
    MCP_SHARED_SCOPES: 'atax:read atax:write atax:admin atax:github:read atax:github:write',
  };
  const handler = createHandler(globalThis.fetch, async (e) => ({ ...e, __ledgerDb: ledger }));
  const rpc = async (method, params = {}, sessionId = 'wf-contract-session') => {
    const req = new Request('https://atax.test/mcp', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
        'Mcp-Session-Id': sessionId,
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
    });
    const res = await handler(req, env, { waitUntil() {} });
    assert.equal(res.status, 200, `Expected HTTP 200 for ${method}`);
    return res.json();
  };
  const unwrap = (rpcResp) => {
    assert.equal(rpcResp.result?.isError, undefined, `Unexpected MCP error: ${JSON.stringify(rpcResp)}`);
    if (rpcResp.result?.structuredContent?.result !== undefined) return rpcResp.result.structuredContent.result;
    return JSON.parse(rpcResp.result.content[0].text);
  };
  const bindSession = async () => {
    const res = await rpc('tools/call', {
      name: 'atax_workflow',
      arguments: {
        operation: 'session.brain.select',
        input: { create: { name: `Contract Test Workspace ${Math.random().toString(36).slice(2, 8)}`, description: 'Workflow-first MCP contract test' } },
      },
    });
    unwrap(res);
  };
  return { rpc, unwrap, bindSession };
}

test('initialize instructions and consolidated atax_capabilities description enforce ATAX 3.0 Techne Workflow-first contract', async () => {
  const { rpc, unwrap } = makeTestWorker();

  const init = await rpc('initialize', {
    protocolVersion: '2025-06-18',
    capabilities: {},
    clientInfo: { name: 'contract-test', version: '1.0' },
  });
  const instructions = init.result?.instructions || '';
  assert.equal(instructions, DUAL_MODALITY_INSTRUCTIONS);
  assert.match(instructions, /TECHNE WORKFLOW-FIRST EXECUTION/i);
  assert.match(instructions, /capability_endpoint/);
  assert.match(instructions, /atax_capability_endpoint_invoke/);
  assert.match(instructions, /validate/);
  for (const mod of ['Techne', 'Neura', 'Hydra', 'Ferna', 'Terra', 'Agora']) {
    assert.ok(instructions.includes(mod), `Initialize instructions must mention module category ${mod}`);
  }
  assert.match(instructions, /direct or indirect recursion/i);
  assert.match(instructions, /Goal -> Workflow Nodes -> Workflow Node Graph -> Graph Nodes/);

  const listed = await rpc('tools/list', {});
  const tools = listed.result?.tools || [];
  assert.deepEqual(
    tools.map((t) => t.name),
    [...PUBLIC_MCP_TOOL_NAMES],
    'tools/list must expose only atax_workflow and its four read-only workflow companion tools',
  );
  const wfTool = tools.find((t) => t.name === PUBLIC_MCP_WORKFLOW_TOOL_NAME);
  assert.ok(wfTool, 'atax_workflow must be exposed in tools/list');
  assert.match(wfTool.description, /Techne Workflow/i);
  assert.match(wfTool.description, /primary public MCP tool/i);

  // Denied direct capability invocation tools must never appear on the public MCP surface.
  const toolNames = new Set(tools.map((t) => t.name));
  for (const denied of DIRECT_CAPABILITY_EXECUTION_DENIED_TOOLS) {
    assert.equal(toolNames.has(denied), false, `Denied tool ${denied} must not be exposed in tools/list`);
  }

  const wfOpsRes = await rpc('tools/call', {
    name: PUBLIC_MCP_WORKFLOW_TOOL_NAME,
    arguments: { operation: 'operations.list', input: {} },
  });
  const wfOps = unwrap(wfOpsRes).operations.map((o) => o.name);
  for (const denied of DIRECT_CAPABILITY_EXECUTION_DENIED_TOOLS) {
    assert.equal(wfOps.includes(denied), false, `Denied tool ${denied} must not appear in atax_workflow operations.list`);
  }
});

test('intro documentation workflow is admitted event-driven and checkpoints wait for external execution', async () => {
  const { rpc, unwrap, bindSession } = makeTestWorker();
  await bindSession();

  const introRes = await rpc('tools/call', {
    name: PUBLIC_MCP_WORKFLOW_TOOL_NAME,
    arguments: {
      operation: 'execute',
      input: {
        definition: {
          nodes: [{ id: 'intro', kind: 'techne_core', operation: 'intro_documentation', input: {}, checkpoints: { output: true, maxBytes: 131072 } }],
          outputNodeId: 'intro',
        },
      },
    },
  });
  const introReceipt = unwrap(introRes);
  assert.equal(introReceipt.status, 'admitted');
  assert.equal(introReceipt.executionMode, 'event_driven');
  assert.ok(introReceipt.initialDispatchIds.length > 0);

  const introCpRes = await rpc('tools/call', {
    name: PUBLIC_MCP_WORKFLOW_TOOL_NAME,
    arguments: {
      operation: 'checkpoint',
      input: { workflow_id: introReceipt.workflowId, run_id: introReceipt.runId, node_id: 'intro', phase: 'output' },
    },
  });
  assert.equal(introCpRes.json.result.isError, true);
  assert.match(introCpRes.json.result.content?.[0]?.text || '', /Checkpoint not found/i);
});

test('client system prompt workflow is admitted event-driven and output waits for an external worker', async () => {
  const { rpc, unwrap, bindSession } = makeTestWorker();
  await bindSession();
  const res = await rpc('tools/call', {
    name: PUBLIC_MCP_WORKFLOW_TOOL_NAME,
    arguments: {
      operation: 'execute',
      input: {
        definition: {
          nodes: [{ id: 'prompt', kind: 'techne_core', operation: 'client_system_prompt_get', input: { format: 'full', client_name: 'TestClient' }, checkpoints: { output: true, maxBytes: 131072 } }],
          outputNodeId: 'prompt',
        },
      },
    },
  });
  const receipt = unwrap(res);
  assert.equal(receipt.status, 'admitted');
  assert.equal(receipt.executionMode, 'event_driven');
  assert.ok(receipt.initialDispatchIds.length > 0);
});

test('docs/atax-3-mcp-workflow-first-contract.md only references verified registered operations and node kinds', () => {
  const docPath = path.join(REPO_ROOT, 'docs/atax-3-mcp-workflow-first-contract.md');
  const doc = fs.readFileSync(docPath, 'utf8');

  // Every backticked `atax_*` identifier in the contract doc must be a real registered tool, single MCP tool, or documented denied/legacy name.
  const registeredToolNames = new Set(TOOLS.map((t) => t.name));
  const allowedSpecialNames = new Set([
    PUBLIC_MCP_WORKFLOW_TOOL_NAME,
    'atax_core',
    'atax_brains',
    'atax_work_socket',
    'atax_capabilities',
    'atax_deployment_proxy',
    ...DIRECT_CAPABILITY_EXECUTION_DENIED_TOOLS,
    ...STOCK_CAPABILITY_GROUPS.map((g) => g.slug),
  ]);

  const matches = [...doc.matchAll(/`(atax_[a-z0-9_]+)`/g)].map((m) => m[1]);
  assert.ok(matches.length > 10, 'Expected substantial verified operation coverage in contract doc');
  for (const op of new Set(matches)) {
    const valid = registeredToolNames.has(op) || allowedSpecialNames.has(op);
    assert.ok(valid, `Documented identifier "${op}" in docs/atax-3-mcp-workflow-first-contract.md is not in the live registry`);
  }

  for (const nk of WORKFLOW_NODE_KINDS) {
    assert.ok(doc.includes(`\`${nk}\``), `Contract doc must document supported node kind "${nk}"`);
  }
});
