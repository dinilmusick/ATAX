/**
 * Shared test helper for bootstrapping an explicit, session-bound Working Brain
 * against an ATAX MCP worker handler without relying on any implicit default,
 * plus a test-only Techne Workflow bridge so legacy domain tests execute
 * through the canonical single `atax_workflow` MCP tool.
 */

import { buildStockCapabilityCatalog } from '../../shared/stock-capabilities.mjs';
import { PUBLIC_MCP_TOOL_NAMES } from '../../shared/techne-workflow-contract.mjs';
import { TOOLS } from './worker.mjs';

const PUBLIC_MCP_TOOL_SET = new Set(PUBLIC_MCP_TOOL_NAMES);

const bootstrapped = new WeakMap();

let _stockSlugMap = null;
export function getStockSlugForTool(toolName) {
  if (!_stockSlugMap) {
    _stockSlugMap = new Map();
    const catalog = buildStockCapabilityCatalog({ tools: TOOLS });
    for (const cap of catalog) {
      for (const ep of cap.endpoints || []) {
        if (ep.id) _stockSlugMap.set(ep.id, cap.slug);
        if (ep.slug) _stockSlugMap.set(ep.slug, cap.slug);
      }
    }
  }
  return _stockSlugMap.get(toolName) || 'atax-platform';
}

const DIRECT_WORKFLOW_OP_MAP = new Map([
  ['atax_session_brain_options', 'session.brain.options'],
  ['atax_session_brain_select', 'session.brain.select'],
  ['atax_context_get', 'session.context.get'],
  ['atax_capabilities_discover', 'discover'],
  ['atax_workflow_compose', 'compose'],
  ['atax_workflow_validate', 'validate'],
  ['atax_workflow_execute', 'execute'],
  ['atax_workflow_inspect', 'inspect'],
  ['atax_workflow_edit', 'edit'],
  ['atax_workflow_rerun', 'rerun'],
  ['atax_workflow_resume', 'resume'],
  ['atax_workflow_cancel', 'cancel'],
  ['atax_workflow_checkpoint_get', 'checkpoint'],
  ['atax_workflow_history_list', 'history'],
  ['atax_workflow_save', 'save'],
  ['atax_workflow_instantiate_for_goal', 'instantiate_for_goal'],
  ['atax_workflow_save_back_to_preset', 'save_back_to_preset'],
  ['atax_workflow_reconcile_stale', 'reconcile_stale'],
  ['atax_workflow_cleanup_expired', 'cleanup_expired'],
]);

const LEGACY_FACADE_NAMES = new Set([
  'atax_core',
  'atax_brains',
  'atax_work_socket',
  'atax_capabilities',
  'atax_deployment_proxy',
]);

function isLegacyFacade(name) {
  return LEGACY_FACADE_NAMES.has(name) || String(name || '').startsWith('atax_module_');
}

/**
 * Test-only bridge that translates legacy domain test `tools/call` requests into
 * real `atax_workflow` Techne Workflow executions so domain tests verify execution
 * through the canonical single-MCP Techne runtime.
 */
export function wrapHandlerWithWorkflowBridge(handler) {
  return async (req, env, ctx) => {
    if (req.method !== 'POST' || !new URL(req.url).pathname.endsWith('/mcp')) {
      return handler(req, env, ctx);
    }
    const rawText = await req.clone().text();
    let parsed;
    try {
      parsed = JSON.parse(rawText);
    } catch {
      return handler(req, env, ctx);
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed) || parsed.method !== 'tools/call') {
      return handler(req, env, ctx);
    }
    const toolName = parsed.params?.name;
    const rawArgs = parsed.params?.arguments || {};
    if (!toolName || PUBLIC_MCP_TOOL_SET.has(toolName)) {
      return handler(req, env, ctx);
    }

    let targetOp = toolName;
    let targetInput = rawArgs;
    if (isLegacyFacade(toolName)) {
      if (typeof rawArgs?.operation === 'string' && rawArgs.operation.trim()) {
        targetOp = rawArgs.operation.trim();
        targetInput = rawArgs.input && typeof rawArgs.input === 'object' ? rawArgs.input : {};
      }
    }

    // Direct workflow / session lifecycle operations map 1:1 onto atax_workflow
    if (DIRECT_WORKFLOW_OP_MAP.has(targetOp)) {
      const mappedOp = DIRECT_WORKFLOW_OP_MAP.get(targetOp);
      const bridgedBody = JSON.stringify({
        ...parsed,
        params: {
          name: 'atax_workflow',
          arguments: { operation: mappedOp, input: targetInput },
        },
      });
      const bridgedReq = new Request(req.url, {
        method: 'POST',
        headers: req.headers,
        body: bridgedBody,
      });
      return handler(bridgedReq, env, ctx);
    }

    // Domain tools execute as a single-node capability_endpoint Techne Workflow
    const capabilityId = getStockSlugForTool(targetOp);
    const execBody = JSON.stringify({
      ...parsed,
      params: {
        name: 'atax_workflow',
        arguments: {
          operation: 'execute',
          input: {
            confirmed: true,
            definition: {
              name: `Test bridge: ${targetOp}`,
              schemaVersion: 1,
              nodes: [
                {
                  id: 'step_1',
                  kind: 'capability_endpoint',
                  capabilityCategory: 'stock',
                  capabilityId,
                  endpointId: targetOp,
                  input: targetInput,
                  checkpoints: { output: true, maxBytes: 131072 },
                },
              ],
              edges: [],
              outputNodeId: 'step_1',
            },
          },
        },
      },
    });
    const execReq = new Request(req.url, {
      method: 'POST',
      headers: req.headers,
      body: execBody,
    });
    const execRes = await handler(execReq, env, ctx);
    if (execRes.status !== 200) return execRes;
    const execJson = await execRes.json();
    const wfResult = execJson?.result;
    if (!wfResult || wfResult.isError) {
      return new Response(JSON.stringify(execJson), { status: 200, headers: execRes.headers });
    }
    const receipt = wfResult.structuredContent?.result;
    if (!receipt || typeof receipt !== 'object') {
      return new Response(JSON.stringify(execJson), { status: 200, headers: execRes.headers });
    }
    if (receipt.status === 'failed') {
      const errMsg = receipt.failure?.message || 'Workflow execution failed';
      const errReply = {
        ...execJson,
        result: {
          isError: true,
          content: [{ type: 'text', text: errMsg }],
          structuredContent: {
            result: { isError: true, error: errMsg },
            ...(wfResult.structuredContent?._guidance ? { _guidance: wfResult.structuredContent._guidance } : {}),
            ...(wfResult.structuredContent?._cortex ? { _cortex: wfResult.structuredContent._cortex } : {}),
          },
        },
      };
      return new Response(JSON.stringify(errReply), { status: 200, headers: execRes.headers });
    }

    // Retrieve full unwrapped node output from checkpoint when available
    let unwrapped = receipt.finalOutputSummary;
    if (receipt.workflowId && receipt.runId) {
      const cpReq = new Request(req.url, {
        method: 'POST',
        headers: req.headers,
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: `cp-${parsed.id ?? 1}`,
          method: 'tools/call',
          params: {
            name: 'atax_workflow',
            arguments: {
              operation: 'checkpoint',
              input: {
                workflow_id: receipt.workflowId,
                run_id: receipt.runId,
                node_id: 'step_1',
                phase: 'output',
              },
            },
          },
        }),
      });
      const cpRes = await handler(cpReq, env, ctx);
      if (cpRes.status === 200) {
        const cpJson = await cpRes.json();
        if (!cpJson?.result?.isError && cpJson?.result?.structuredContent?.result?.payload !== undefined) {
          unwrapped = cpJson.result.structuredContent.result.payload;
        }
      }
    }

    // Preserve context_ref, _guidance, _cortex on unwrapped payload
    const contextRef = receipt.context_ref || wfResult.structuredContent?.result?.context_ref;
    if (contextRef) {
      if (unwrapped && typeof unwrapped === 'object' && !Array.isArray(unwrapped)) {
        if (!unwrapped.context_ref) unwrapped = { ...unwrapped, context_ref: contextRef };
      } else if (Array.isArray(unwrapped)) {
        unwrapped = { value: unwrapped, context_ref: contextRef };
      }
    }
    const guidance = wfResult.structuredContent?._guidance || receipt._guidance;
    const cortex = wfResult.structuredContent?._cortex || receipt._cortex;
    const textPayload = unwrapped && typeof unwrapped === 'object' && !Array.isArray(unwrapped)
      ? { ...unwrapped, ...(guidance ? { _guidance: guidance } : {}), ...(cortex ? { _cortex: cortex } : {}) }
      : unwrapped;

    const bridgedReply = {
      ...execJson,
      result: {
        content: [{ type: 'text', text: JSON.stringify(textPayload) }],
        structuredContent: {
          result: unwrapped,
          ...(guidance ? { _guidance: guidance } : {}),
          ...(cortex ? { _cortex: cortex } : {}),
        },
      },
    };
    return new Response(JSON.stringify(bridgedReply), { status: 200, headers: execRes.headers });
  };
}

export async function ensureTestWorkingBrainSession(
  handler,
  env,
  {
    token = null,
    sessionId = 'atax-test-session',
    workspaceName = 'ATAX Test Workspace',
    description = 'Explicit session fixture for MCP unit tests',
    url = 'https://atax.example/mcp',
    force = false,
  } = {},
) {
  if (!force) {
    let bySession = bootstrapped.get(handler);
    if (!bySession) {
      bySession = new Map();
      bootstrapped.set(handler, bySession);
    }
    const cacheKey = `${String(env?.MCP_SHARED_SUBJECT || env?.MCP_ATAX_OWNER_JWT_SUBJECT || 'owner')}::${sessionId}`;
    if (bySession.has(cacheKey)) {
      return bySession.get(cacheKey);
    }
  }

  const bootstrapEnv = {
    ...(env || {}),
    MCP_SHARED_SCOPES: 'atax:read atax:write atax:verify',
  };
  const headers = {
    'Content-Type': 'application/json',
    'Mcp-Session-Id': sessionId,
    ...(token ? { Authorization: `Bearer ${token}` } : {}),
  };

  const callOp = async (operation, input) => {
    const workflowOp = operation === 'atax_session_brain_options'
      ? 'session.brain.options'
      : operation === 'atax_session_brain_select'
        ? 'session.brain.select'
        : operation;
    const params = { name: 'atax_workflow', arguments: { operation: workflowOp, input } };
    const res = await handler(
      new Request(url, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: `bootstrap-${operation}`,
          method: 'tools/call',
          params,
        }),
      }),
      bootstrapEnv,
    );
    return res.json();
  };

  const optPayload = await callOp('atax_session_brain_options', {});
  const optResult = optPayload?.result?.structuredContent?.result || optPayload?.result?.structuredContent || {};
  const existingSelectedId = optResult.selected_working_brain_id;
  if (
    existingSelectedId &&
    Array.isArray(optResult.options) &&
    optResult.options.some((b) => b.id === existingSelectedId)
  ) {
    const bound = { sessionId, workingBrainId: existingSelectedId };
    let bySession = bootstrapped.get(handler);
    if (!bySession) {
      bySession = new Map();
      bootstrapped.set(handler, bySession);
    }
    const cacheKey = `${String(env?.MCP_SHARED_SUBJECT || env?.MCP_ATAX_OWNER_JWT_SUBJECT || 'owner')}::${sessionId}`;
    bySession.set(cacheKey, bound);
    return bound;
  }

  const existingNamed = Array.isArray(optResult.options)
    ? optResult.options.find((b) => b.name === workspaceName)
    : null;
  const selectPayload = await callOp(
    'atax_session_brain_select',
    existingNamed
      ? { working_brain_id: existingNamed.id }
      : { create: { name: workspaceName, description } },
  );
  if (selectPayload?.error || selectPayload?.result?.isError) {
    throw new Error(`Unable to bootstrap test Working Brain session: ${JSON.stringify(selectPayload)}`);
  }
  const selectResult = selectPayload?.result?.structuredContent?.result || selectPayload?.result?.structuredContent || {};
  const workingBrainId =
    selectResult?.working_brain?.id ||
    selectResult?.session_binding?.working_brain_id ||
    existingNamed?.id ||
    null;

  const bound = { sessionId, workingBrainId };
  let bySession = bootstrapped.get(handler);
  if (!bySession) {
    bySession = new Map();
    bootstrapped.set(handler, bySession);
  }
  const cacheKey = `${String(env?.MCP_SHARED_SUBJECT || env?.MCP_ATAX_OWNER_JWT_SUBJECT || 'owner')}::${sessionId}`;
  bySession.set(cacheKey, bound);
  return bound;
}

export function createSessionBindingRpcHandler(store = new Map()) {
  return (rpcName, params = {}) => {
    const owner = params.owner_subject_in || params.principal_id_in || 'owner';
    const sessionId = params.session_id_in || '';
    const key = `${owner}::${sessionId}`;
    if (rpcName === 'atax_working_brain_session_select_v1') {
      const rec = {
        owner_subject: owner,
        principal_id: owner,
        session_id: sessionId,
        working_brain_id: params.working_brain_id_in,
        selected_at: params.selected_at_in || new Date().toISOString(),
      };
      store.set(key, rec);
      return { handled: true, value: rec };
    }
    if (rpcName === 'atax_working_brain_session_get_v1') {
      return { handled: true, value: store.get(key) || null };
    }
    return { handled: false, value: null };
  };
}
