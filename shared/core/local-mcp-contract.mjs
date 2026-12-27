/**
 * Canonical Local MCP Server Contract for ATAX Remote Applications.
 *
 * Every ATAX Remote (Android, iOS, macOS, Linux) may optionally expose an
 * authenticated local MCP server to local MCP clients. Its tools MUST be:
 *   1. Discoverable with typed schemas.
 *   2. Authenticated & principal/worker scoped (never anonymous).
 *   3. Limited strictly to the user's authorized shared operations plus that
 *      device's declared local capabilities (never cross-worker or raw Vault secrets).
 *   4. Auditable via canonical shared-core receipts.
 */

import { createSharedCoreError, SHARED_CORE_ERROR_CODES } from './errors.mjs';
import { createSharedCoreReceipt } from './receipts.mjs';
import { SHARED_CORE_SUPPORTED_PLATFORMS } from './version.mjs';

export const LOCAL_MCP_CONTRACT_VERSION = 'atax-remote-local-mcp-v1';

export const LOCAL_MCP_ALLOWED_SHARED_TOOLS = Object.freeze([
  'atax_working_brain_load',
  'atax_workflow',
  'atax_workflow_nodes',
  'atax_workflow_handle_suggest',
  'atax_workflow_debug',
  'atax_workflow_run_history',
  'atax_plan',
]);

export const LOCAL_MCP_FORBIDDEN_TOOLS = Object.freeze([
  'vault_raw_secret_read',
  'vault_export_all',
  'agora_enumerate_other_workers',
  'direct_capability_bypass',
]);

export function validateLocalMcpAuthContext(auth = {}) {
  const errors = [];
  if (!auth || typeof auth !== 'object') {
    return {
      authorized: false,
      errorEnvelope: createSharedCoreError(
        SHARED_CORE_ERROR_CODES.LOCAL_MCP_AUTH_REQUIRED,
        'Local MCP request requires an authenticated principal and device worker context.',
        { httpStatus: 401, domain: 'local_mcp' },
      ),
    };
  }
  const principalId = String(auth.principalId || '').trim();
  const workerId = String(auth.workerId || '').trim();
  const platform = String(auth.platform || '').trim().toLowerCase();
  const authMethod = String(auth.authMethod || '').trim().toLowerCase();
  const tokenVerified = auth.tokenVerified === true;
  const scopes = Array.isArray(auth.scopes)
    ? auth.scopes.map((s) => String(s || '').trim()).filter(Boolean)
    : [];

  if (!principalId) errors.push('principalId is required');
  if (!workerId) errors.push('workerId is required');
  if (!SHARED_CORE_SUPPORTED_PLATFORMS.includes(platform) || platform === 'main') {
    errors.push('platform must be one of android, ios, macos, linux');
  }
  if (!['bearer_token', 'passkey_session', 'mtls', 'os_ipc_authenticated'].includes(authMethod)) {
    errors.push('authMethod must be an authenticated transport mechanism');
  }
  if (!tokenVerified) errors.push('authentication token must be verified before tool access');
  if (scopes.length === 0) errors.push('at least one explicit scope is required');
  if (scopes.includes('*')) errors.push('wildcard scope "*" is forbidden on local MCP servers');

  if (errors.length > 0) {
    return {
      authorized: false,
      errorEnvelope: createSharedCoreError(
        SHARED_CORE_ERROR_CODES.LOCAL_MCP_AUTH_REQUIRED,
        `Local MCP authentication rejected: ${errors.join('; ')}.`,
        { httpStatus: 401, domain: 'local_mcp', details: { errors } },
      ),
    };
  }

  return {
    authorized: true,
    context: Object.freeze({
      contractVersion: LOCAL_MCP_CONTRACT_VERSION,
      principalId,
      workerId,
      platform,
      authMethod,
      scopes: Object.freeze(scopes),
    }),
    errorEnvelope: null,
  };
}

export function evaluateLocalMcpToolAccess(input = {}) {
  const authCheck = validateLocalMcpAuthContext(input.auth);
  if (!authCheck.authorized) {
    return {
      allowed: false,
      reason: 'AUTH_REQUIRED',
      errorEnvelope: authCheck.errorEnvelope,
      receipt: createSharedCoreReceipt({
        domain: 'local_mcp',
        operation: String(input.toolName || 'unknown_tool'),
        status: 'denied',
        platform: input.auth?.platform || 'linux',
        principalId: input.auth?.principalId || null,
        workerId: input.auth?.workerId || null,
        correlationId: input.correlationId || null,
        errorCode: SHARED_CORE_ERROR_CODES.LOCAL_MCP_AUTH_REQUIRED,
        summary: 'Local MCP tool invocation denied: unauthenticated caller.',
      }),
    };
  }

  const toolName = String(input.toolName || '').trim();
  const targetWorkerId = input.targetWorkerId ? String(input.targetWorkerId).trim() : authCheck.context.workerId;
  const declaredLocalTools = Array.isArray(input.declaredLocalTools)
    ? input.declaredLocalTools.map((t) => String(t || '').trim()).filter(Boolean)
    : [];

  if (!toolName || LOCAL_MCP_FORBIDDEN_TOOLS.includes(toolName)) {
    const errorEnvelope = createSharedCoreError(
      SHARED_CORE_ERROR_CODES.LOCAL_MCP_SCOPE_DENIED,
      `Tool "${toolName || 'empty'}" is forbidden on ATAX Remote local MCP servers.`,
      { httpStatus: 403, domain: 'local_mcp', details: { toolName } },
    );
    return {
      allowed: false,
      reason: 'FORBIDDEN_TOOL',
      errorEnvelope,
      receipt: createSharedCoreReceipt({
        domain: 'local_mcp',
        operation: toolName || 'unknown_tool',
        status: 'denied',
        platform: authCheck.context.platform,
        principalId: authCheck.context.principalId,
        workerId: authCheck.context.workerId,
        correlationId: input.correlationId || null,
        errorCode: SHARED_CORE_ERROR_CODES.LOCAL_MCP_SCOPE_DENIED,
        summary: `Denied forbidden local MCP tool "${toolName || 'empty'}".`,
      }),
    };
  }

  if (targetWorkerId !== authCheck.context.workerId) {
    const errorEnvelope = createSharedCoreError(
      SHARED_CORE_ERROR_CODES.AGORA_WORKER_ISOLATION_VIOLATION,
      `Local MCP server on worker "${authCheck.context.workerId}" cannot target another worker "${targetWorkerId}".`,
      { httpStatus: 403, domain: 'local_mcp', details: { workerId: authCheck.context.workerId, targetWorkerId } },
    );
    return {
      allowed: false,
      reason: 'CROSS_WORKER_TARGET_DENIED',
      errorEnvelope,
      receipt: createSharedCoreReceipt({
        domain: 'local_mcp',
        operation: toolName,
        status: 'denied',
        platform: authCheck.context.platform,
        principalId: authCheck.context.principalId,
        workerId: authCheck.context.workerId,
        correlationId: input.correlationId || null,
        errorCode: SHARED_CORE_ERROR_CODES.AGORA_WORKER_ISOLATION_VIOLATION,
        summary: 'Cross-worker local MCP invocation denied.',
      }),
    };
  }

  const isSharedTool = LOCAL_MCP_ALLOWED_SHARED_TOOLS.includes(toolName);
  const isDeclaredLocalTool = declaredLocalTools.includes(toolName);

  if (!isSharedTool && !isDeclaredLocalTool) {
    const errorEnvelope = createSharedCoreError(
      SHARED_CORE_ERROR_CODES.LOCAL_MCP_SCOPE_DENIED,
      `Tool "${toolName}" is not an authorized shared tool or declared local capability for worker "${authCheck.context.workerId}".`,
      { httpStatus: 403, domain: 'local_mcp', details: { toolName, declaredLocalTools } },
    );
    return {
      allowed: false,
      reason: 'UNDECLARED_TOOL',
      errorEnvelope,
      receipt: createSharedCoreReceipt({
        domain: 'local_mcp',
        operation: toolName,
        status: 'denied',
        platform: authCheck.context.platform,
        principalId: authCheck.context.principalId,
        workerId: authCheck.context.workerId,
        correlationId: input.correlationId || null,
        errorCode: SHARED_CORE_ERROR_CODES.LOCAL_MCP_SCOPE_DENIED,
        summary: `Denied undeclared tool "${toolName}".`,
      }),
    };
  }

  const requiredScope = isSharedTool ? 'atax:shared:invoke' : 'atax:local:invoke';
  const hasScope =
    authCheck.context.scopes.includes(requiredScope) ||
    authCheck.context.scopes.includes(`tool:${toolName}`);

  if (!hasScope) {
    const errorEnvelope = createSharedCoreError(
      SHARED_CORE_ERROR_CODES.LOCAL_MCP_SCOPE_DENIED,
      `Caller lacks required scope "${requiredScope}" for tool "${toolName}".`,
      { httpStatus: 403, domain: 'local_mcp', details: { toolName, requiredScope } },
    );
    return {
      allowed: false,
      reason: 'MISSING_SCOPE',
      errorEnvelope,
      receipt: createSharedCoreReceipt({
        domain: 'local_mcp',
        operation: toolName,
        status: 'denied',
        platform: authCheck.context.platform,
        principalId: authCheck.context.principalId,
        workerId: authCheck.context.workerId,
        correlationId: input.correlationId || null,
        errorCode: SHARED_CORE_ERROR_CODES.LOCAL_MCP_SCOPE_DENIED,
        summary: `Denied tool "${toolName}" due to missing scope "${requiredScope}".`,
      }),
    };
  }

  return {
    allowed: true,
    toolCategory: isSharedTool ? 'shared_control_plane' : 'device_local',
    context: authCheck.context,
    errorEnvelope: null,
    receipt: createSharedCoreReceipt({
      domain: 'local_mcp',
      operation: toolName,
      status: 'succeeded',
      platform: authCheck.context.platform,
      principalId: authCheck.context.principalId,
      workerId: authCheck.context.workerId,
      correlationId: input.correlationId || null,
      summary: `Authorized ${isSharedTool ? 'shared' : 'device-local'} MCP tool "${toolName}".`,
      evidence: {
        toolCategory: isSharedTool ? 'shared_control_plane' : 'device_local',
        authMethod: authCheck.context.authMethod,
      },
    }),
  };
}
