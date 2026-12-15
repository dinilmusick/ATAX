/**
 * Shared test helper for bootstrapping an explicit, session-bound Working Brain
 * against an ATAX MCP worker handler without relying on any implicit default.
 */

const bootstrapped = new WeakMap();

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
  const surface = String(bootstrapEnv.MCP_TOOL_SURFACE || 'consolidated').trim().toLowerCase();
  const isModuleSurface = surface === 'modules';
  const isConsolidatedSurface = surface === 'consolidated';
  const headers = {
    'Content-Type': 'application/json',
    'Mcp-Session-Id': sessionId,
    ...(token ? { Authorization: `Bearer ${token}` } : {}),
  };

  const callOp = async (operation, input) => {
    const params = isModuleSurface
      ? { name: 'atax_module_visions', arguments: { operation, input } }
      : isConsolidatedSurface
        ? { name: 'atax_brains', arguments: { operation, input } }
        : { name: operation, arguments: input };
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
