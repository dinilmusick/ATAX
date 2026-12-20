/**
 * tools/atax-mcp/consolidated-tools.mjs
 * Consolidated ATAX MCP surface: five stable public endpoints that gather the
 * full tool registry.
 *
 *   1. atax_core              — startup documentation, orientation, canonical skills catalogue
 *   2. atax_brains            — Working Brain / Second Brain context plane
 *   3. atax_work_socket       — Work execution plane: enter, occupy and commit Work Sockets,
 *                               including the capability execution environments around them
 *                               (GitHub Codespaces, ATAX Remote local workers, disposable CI)
 *   4. atax_capabilities      — Workflow-first discovery and Techne Workflow lifecycle;
 *                               capabilities execute exclusively as Techne-category Workflow nodes
 *   5. atax_deployment_proxy  — route the same four endpoints to another ATAX deployment
 *                               registered in the canonical atax_workers ledger, for
 *                               cross-deployment differential testing and failover
 *
 * Each endpoint is a stable dispatcher over the existing registered tools, following the
 * same operations.list / operation / input contract as the module surface. Every facet
 * executes through the canonical runCall path, so scopes, Working Brain session binding,
 * guidance and telemetry remain identical to the underlying tools.
 */
import { DIRECT_CAPABILITY_EXECUTION_DENIED_TOOLS, DIRECT_EXECUTION_BYPASS_DENIED_OPERATIONS } from '../../shared/stock-capabilities.mjs';
import { assertSafeBridgeUrl } from './github-codespaces-transport.mjs';

const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);

const PROXY_DEFAULT_TIMEOUT_MS = 60_000;
const PROXY_MAX_TIMEOUT_MS = 120_000;
const PROXY_MAX_RESPONSE_BYTES = 262_144;

export const CONSOLIDATED_ENDPOINTS = Object.freeze([
  {
    name: 'atax_core',
    description: 'ATAX core startup documentation and orientation: intro operating manual, ready-to-copy client system prompt, and the canonical skills catalogue (search, read, executable spec).',
    operations: [
      'atax_intro_documentation',
      'atax_client_system_prompt_get',
      'atax_skills_search',
      'atax_skill_get',
      'atax_skill_executable_spec',
    ],
  },
  {
    name: 'atax_brains',
    description: 'ATAX Brain context plane: Working Brain session selection and binding, focal viewport stepping, canonical graph context, domain-space memory (store verified discoveries, record failures), and capability suggestions.',
    operations: [
      'atax_session_brain_options',
      'atax_session_brain_select',
      'atax_context_get',
      'atax_context_prompt',
      'atax_query_graph',
      'atax_brain_list',
      'atax_brain_working_list',
      'atax_brain_working_create',
      'atax_brain_working_select',
      'atax_brain_working_get',
      'atax_brain_viewport_get',
      'atax_brain_viewport_step',
      'atax_brain_viewport_back',
      'atax_brain_viewport_forward',
      'atax_brain_viewport_jump',
      'atax_brain_working_mount',
      'atax_brain_working_unmount',
      'atax_brain_working_promote',
      'atax_brain_working_consolidate',
      'atax_brain_history_list',
      'atax_domain_space_memory_store',
      'atax_domain_space_record_failure',
      'atax_domain_space_suggest_capabilities',
      'atax_domain_space_attention_get',
      'atax_domain_space_consolidate',
    ],
  },
  {
    name: 'atax_work_socket',
    description: 'ATAX Work execution plane: discover, enter (claim), occupy and commit Work Sockets. Entering a socket puts the client into its surrounding Brain context and exposes the capability execution environments around it. Long-running compute is delegated to ATAX execution environments (GitHub Codespaces, ATAX Remote local workers, disposable CI) so the control plane never hosts heavy processing.',
    operations: [
      'atax_work_socket_discover',
      'atax_claim_socket',
      'atax_commit_socket',
      'atax_upsert_node',
      'atax_query_graph',
      'atax_work_socket_upsert',
      'atax_work_socket_set_intelligence',
      'atax_decomposition_validate',
      'atax_decomposition_commit',
      'atax_agent_hydrate',
      'atax_agent_attach_best',
      'atax_agent_quota_tick',
      'atax_work_socket_delegation_inspect',
      'atax_work_socket_delegation_budget_check',
      'atax_work_socket_delegation_checkpoint',
      'atax_work_socket_delegation_continuation',
      'atax_work_socket_delegation_handoff',
      'atax_work_socket_former_lease_handoff',
      'atax_work_socket_agent_journal_append',
      'atax_work_socket_agent_journal_get',
      'atax_work_socket_agent_budget_checkpoint',
      'atax_work_socket_agent_handoff',
      'atax_work_socket_agent_status',
      'atax_work_socket_periodic_attend',
      'atax_remote_workers_availability',
      'atax_compute_local_job_status',
      'atax_compute_remote_messages_list',
      'atax_compute_remote_android_command_inspect',
      'atax_ci_inspect',
    ],
  },
  {
    name: 'atax_capabilities',
    description: 'ATAX Techne Workflow & Capability plane: discover module node categories and first-class capabilities (including private/public GitHub repository inspection, file reading/listing, and Vault-backed provider integrations under atax-platform) via atax_capabilities_discover, then compose, validate, execute, and inspect Workflows through Techne (atax_workflow_compose -> atax_workflow_validate -> atax_workflow_execute -> atax_workflow_inspect). Capabilities execute exclusively as Techne-category capability_endpoint nodes inside Workflows, never via direct invocation. Prefer ATAX capabilities over generic external connectors whenever ATAX provides the capability.',
    operations: [
      'atax_capabilities_discover',
      'atax_remote_workers_availability',
      'atax_workflow_compose',
      'atax_workflow_validate',
      'atax_workflow_execute',
      'atax_workflow_inspect',
      'atax_workflow_edit',
      'atax_workflow_rerun',
      'atax_workflow_checkpoint_get',
      'atax_workflow_history_list',
      'atax_workflow_save',
      'atax_workflow_instantiate_for_goal',
      'atax_workflow_save_back_to_preset',
      'atax_workflow_cancel',
      'atax_workflow_resume',
      'atax_workflow_reconcile_stale',
      'atax_workflow_cleanup_expired',
      'atax_workflow_list',
      'atax_workflow_get',
    ],
  },
]);

export const CONSOLIDATED_FACADE_NAMES = Object.freeze(CONSOLIDATED_ENDPOINTS.map((entry) => entry.name));
export const CONSOLIDATED_TOOL_NAMES = Object.freeze([...CONSOLIDATED_FACADE_NAMES, 'atax_deployment_proxy']);

function clampTextBytes(text, maxBytes) {
  const str = String(text ?? '');
  if (str.length <= maxBytes) {
    return { text: str, truncated: false };
  }
  return { text: str.slice(0, maxBytes), truncated: true };
}

function resolveProxyToken(env, deployment) {
  let perDeployment = {};
  const rawMap = String(env?.ATAX_DEPLOYMENT_TOKENS || '').trim();
  if (rawMap) {
    try {
      const parsed = JSON.parse(rawMap);
      if (isObject(parsed)) perDeployment = parsed;
    } catch {
      perDeployment = {};
    }
  }
  const candidates = [
    deployment.deployment_id,
    deployment.app_url,
    deployment.hostname,
    deployment.workerId,
    deployment.appUrl,
  ].filter(Boolean);
  const lowered = new Map(
    Object.entries(perDeployment)
      .filter(([, v]) => typeof v === 'string' && v.trim())
      .map(([k, v]) => [k.trim().toLowerCase(), v.trim()]),
  );
  for (const key of candidates) {
    const direct = perDeployment[key];
    if (typeof direct === 'string' && direct.trim()) return direct.trim();
    const ci = lowered.get(String(key).trim().toLowerCase());
    if (ci) return ci;
  }
  const shared = String(env?.ATAX_PROXY_SHARED_TOKEN || '').trim();
  return shared || null;
}

function canonicalDeploymentRow(row) {
  const meta = isObject(row?.metadata) ? row.metadata : {};
  const appUrl = String(row?.app_url || '').trim();
  let hostname = null;
  try {
    hostname = appUrl ? new URL(appUrl).hostname.toLowerCase() : null;
  } catch {
    hostname = null;
  }
  return {
    deployment_id: String(row?.worker_id || ''),
    app_url: appUrl,
    hostname,
    status: String(row?.status || 'stale'),
    registered_at: String(row?.registered_at || ''),
    last_heartbeat_at: String(row?.last_heartbeat_at || ''),
    capabilities: Array.isArray(meta.capabilities)
      ? meta.capabilities.map((c) => String(c).trim()).filter(Boolean)
      : [],
    region: typeof meta.region === 'string' && meta.region.trim() ? meta.region.trim() : null,
  };
}

export function createConsolidatedTools({ tools, invokeTool, canUseScope }) {
  const byName = new Map((Array.isArray(tools) ? tools : []).filter((entry) => entry?.name).map((entry) => [entry.name, entry]));
  const facadeSchema = {
    type: 'object',
    properties: {
      operation: {
        type: 'string',
        minLength: 1,
        maxLength: 160,
        description: 'operations.list, or an exact registered operation name for this endpoint.',
      },
      input: {
        type: 'object',
        description: 'Arguments for the selected operation, matching its registered input schema.',
      },
    },
    required: ['operation'],
    additionalProperties: false,
  };

  const endpoints = CONSOLIDATED_ENDPOINTS.map((endpoint) => {
    const opMap = new Map();
    for (const op of endpoint.operations) {
      if (DIRECT_CAPABILITY_EXECUTION_DENIED_TOOLS.includes(op) || DIRECT_EXECUTION_BYPASS_DENIED_OPERATIONS.includes(op)) continue;
      const entry = byName.get(op);
      if (entry) opMap.set(op, entry);
    }
    return {
      ...endpoint,
      opMap,
      tool: {
        name: endpoint.name,
        description: `${endpoint.description} Supports operations.list and the registered operations listed by this endpoint.`,
        scope: 'atax:read',
        inputSchema: facadeSchema,
        invoke: async (args, _db, principal, context = {}) => {
          if (!isObject(args) || typeof args.operation !== 'string' || !args.operation.trim()) {
            return { isError: true, content: [{ type: 'text', text: `A ${endpoint.name} operation is required.` }] };
          }
          const operation = args.operation.trim();
          const visibleOperations = [...opMap.values()]
            .filter((entry) => canUseScope(principal, entry.scope))
            .map(({ name, description, inputSchema, scope }) => ({ name, description, inputSchema, scope }));
          if (operation === 'operations.list') {
            return {
              endpoint: endpoint.name,
              operations: [
                { name: 'operations.list', description: 'List operations authorized for this principal.' },
                ...visibleOperations,
              ],
            };
          }
          if (DIRECT_CAPABILITY_EXECUTION_DENIED_TOOLS.includes(operation) || DIRECT_EXECUTION_BYPASS_DENIED_OPERATIONS.includes(operation)) {
            return {
              isError: true,
              content: [{
                type: 'text',
                text: `WORKFLOW_ONLY_EXECUTION_REQUIRED: Direct execution of '${operation}' outside Techne Workflows is disabled at the server boundary. Discover capabilities with atax_capabilities operation atax_capabilities_discover and execute '${operation}' as a Techne Workflow node via atax_workflow_compose + atax_workflow_execute.`,
              }],
            };
          }
          const entry = opMap.get(operation);
          if (!entry) {
            return {
              isError: true,
              content: [{
                type: 'text',
                text: `Unknown operation '${operation.slice(0, 160)}' for ${endpoint.name}. Call operations.list for the registered operations.`,
              }],
            };
          }
          if (!canUseScope(principal, entry.scope)) {
            return { isError: true, content: [{ type: 'text', text: 'Principal or scope not authorized for this operation' }] };
          }
          const input = isObject(args.input) ? args.input : {};
          const response = await invokeTool(entry.name, input, principal, context.env, context.fetcher, {
            skipEnvelope: true,
            sessionId: context.sessionId,
            clientSessionId: context.clientSessionId,
            executionCtx: context.executionCtx,
          });
          if (isObject(response) && response.isError === true) return response;
          if (isObject(response) && response.structuredContent && Object.prototype.hasOwnProperty.call(response.structuredContent, 'result')) {
            return response.structuredContent.result;
          }
          return response;
        },
      },
    };
  });

  const endpointByName = new Map(endpoints.map((entry) => [entry.name, entry]));
  const proxyEndpointNames = CONSOLIDATED_FACADE_NAMES;

  const proxyTool = {
    name: 'atax_deployment_proxy',
    description: 'Route the four consolidated ATAX endpoints (atax_core, atax_brains, atax_work_socket, atax_capabilities) to another ATAX deployment registered in the canonical atax_workers ledger. Supports operations.list, deployments.list, health, and proxy. Useful for cross-deployment differential testing: the same operation can be replayed against a different worker to determine whether a failure is deployment-specific.',
    scope: 'atax:read',
    inputSchema: {
      type: 'object',
      properties: {
        operation: {
          type: 'string',
          minLength: 1,
          maxLength: 160,
          description: 'operations.list, deployments.list, health, or proxy.',
        },
        input: { type: 'object', description: 'Arguments for the selected proxy operation.' },
      },
      required: ['operation'],
      additionalProperties: false,
    },
    invoke: async (args, db, principal, context = {}) => {
      if (!isObject(args) || typeof args.operation !== 'string' || !args.operation.trim()) {
        return { isError: true, content: [{ type: 'text', text: 'A atax_deployment_proxy operation is required.' }] };
      }
      const operation = args.operation.trim();
      const visibleOperations = [
        { name: 'operations.list', description: 'List operations authorized for this principal.' },
        { name: 'deployments.list', description: 'List ATAX deployments registered in the canonical atax_workers ledger.' },
        { name: 'health', description: 'Read the target deployment /health endpoint.' },
        { name: 'proxy', description: 'Forward a consolidated endpoint operation to a target deployment.' },
      ];
      if (operation === 'operations.list') {
        return { endpoint: 'atax_deployment_proxy', operations: visibleOperations };
      }
      const input = isObject(args.input) ? args.input : {};
      const env = context.env || {};
      const fetcher = context.fetcher || fetch;

      if (operation === 'deployments.list') {
        try {
          const rows = await db.request('atax_workers?select=worker_id,app_url,status,registered_at,last_heartbeat_at,metadata&order=last_heartbeat_at.desc&limit=50');
          const deployments = Array.isArray(rows) ? rows.map(canonicalDeploymentRow) : [];
          return {
            deployments,
            count: deployments.length,
            active: deployments.filter((d) => d.status === 'active').length,
          };
        } catch (error) {
          return {
            isError: true,
            content: [{ type: 'text', text: `Unable to read the ATAX deployments ledger: ${error instanceof Error ? error.message : String(error)}` }],
          };
        }
      }

      let target = null;
      let targetError = null;
      const selector = String(input.deployment || '').trim();
      if (selector) {
        try {
          const rows = await db.request('atax_workers?select=worker_id,app_url,status,registered_at,last_heartbeat_at,metadata&order=last_heartbeat_at.desc&limit=200');
          const deployments = (Array.isArray(rows) ? rows : []).map(canonicalDeploymentRow);
          const needle = selector.toLowerCase();
          target = deployments.find((d) => d.deployment_id.toLowerCase() === needle)
            || deployments.find((d) => d.app_url.toLowerCase() === needle)
            || deployments.find((d) => d.hostname === needle)
            || null;
          if (!target) targetError = `No registered ATAX deployment matches '${selector.slice(0, 160)}'. Call deployments.list for the registered deployments.`;
        } catch (error) {
          targetError = `Unable to read the ATAX deployments ledger: ${error instanceof Error ? error.message : String(error)}`;
        }
      } else {
        targetError = 'A target deployment is required: pass input.deployment as a deployment ID or app URL from deployments.list.';
      }
      if (!target) {
        return { isError: true, content: [{ type: 'text', text: targetError || 'Target deployment unavailable.' }] };
      }

      let baseUrl;
      try {
        baseUrl = assertSafeBridgeUrl(target.app_url);
      } catch {
        return {
          isError: true,
          content: [{ type: 'text', text: `Deployment app_url for ${target.deployment_id} must be a public HTTPS URL without credentials.` }],
        };
      }

      if (operation === 'health') {
        const timeoutMs = Math.max(1_000, Math.min(PROXY_MAX_TIMEOUT_MS, Number(input.timeout_ms) || 15_000));
        try {
          const started = Date.now();
          const res = await fetcher(`${baseUrl}/health`, {
            method: 'GET',
            headers: { accept: 'application/json', 'user-agent': 'atax-mcp-deployment-proxy' },
            redirect: 'manual',
            signal: AbortSignal.timeout(timeoutMs),
          });
          let body = null;
          try { body = await res.json(); } catch { body = null; }
          return {
            ok: res.ok,
            deployment: { deployment_id: target.deployment_id, app_url: target.app_url },
            status: res.status,
            duration_ms: Date.now() - started,
            body,
          };
        } catch (error) {
          return {
            ok: false,
            deployment: { deployment_id: target.deployment_id, app_url: target.app_url },
            error: `Deployment health check failed: ${error instanceof Error ? error.name || error.message : String(error)}`,
          };
        }
      }

      if (operation !== 'proxy') {
        return {
          isError: true,
          content: [{ type: 'text', text: `Unknown operation '${operation.slice(0, 160)}' for atax_deployment_proxy. Call operations.list for the registered operations.` }],
        };
      }

      const endpoint = String(input.endpoint || '').trim();
      if (!proxyEndpointNames.includes(endpoint)) {
        return {
          isError: true,
          content: [{ type: 'text', text: `input.endpoint must be one of: ${proxyEndpointNames.join(', ')}.` }],
        };
      }
      const remoteOperation = String(input.operation || '').trim();
      if (!remoteOperation) {
        return { isError: true, content: [{ type: 'text', text: 'input.operation is required (an operation of the target endpoint, or operations.list).' }] };
      }
      const remoteInput = isObject(input.input) ? input.input : {};
      const timeoutMs = Math.max(1_000, Math.min(PROXY_MAX_TIMEOUT_MS, Number(input.timeout_ms) || PROXY_DEFAULT_TIMEOUT_MS));
      const token = resolveProxyToken(env, target);
      if (!token) {
        return {
          ok: false,
          executed: false,
          proxy_configured: false,
          deployment: { deployment_id: target.deployment_id, app_url: target.app_url },
          reason: 'deployment_proxy_token_not_configured',
          note: 'Configure ATAX_PROXY_SHARED_TOKEN or ATAX_DEPLOYMENT_TOKENS in canonical Supabase settings (atax_private.mcp_server_settings via atax_mcp_set_settings_v1) to let deployments call each other. Cloudflare Workers only require ATAX_SUPABASE_URL and ATAX_SUPABASE_SECRET_KEY.',
          handoff_spec: {
            transport: 'https_mcp_jsonrpc',
            url: `${baseUrl}/mcp`,
            method: 'POST',
            headers: { 'content-type': 'application/json', authorization: 'Bearer <deployment MCP token>', 'mcp-session-id': '<stable session id>' },
            body: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: endpoint, arguments: { operation: remoteOperation, input: remoteInput } } },
          },
        };
      }

      const sessionId = String(input.session_id || '').trim().slice(0, 120) || String(context.sessionId || '').trim().slice(0, 120) || `deployment-proxy-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
      const started = Date.now();
      try {
        const res = await fetcher(`${baseUrl}/mcp`, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            accept: 'application/json',
            'user-agent': 'atax-mcp-deployment-proxy',
            authorization: `Bearer ${token}`,
            'mcp-session-id': sessionId,
          },
          body: JSON.stringify({
            jsonrpc: '2.0',
            id: 1,
            method: 'tools/call',
            params: { name: endpoint, arguments: { operation: remoteOperation, input: remoteInput } },
          }),
          redirect: 'manual',
          signal: AbortSignal.timeout(timeoutMs),
        });
        let payload = null;
        try { payload = await res.json(); } catch { payload = null; }
        const durationMs = Date.now() - started;
        if (!res.ok) {
          const message = clampTextBytes(payload?.error?.message || payload?.error || `HTTP ${res.status}`, 480).text;
          return {
            ok: false,
            deployment: { deployment_id: target.deployment_id, app_url: target.app_url },
            endpoint,
            operation: remoteOperation,
            status: res.status,
            duration_ms: durationMs,
            error: message,
          };
        }
        if (payload?.error) {
          return {
            ok: false,
            deployment: { deployment_id: target.deployment_id, app_url: target.app_url },
            endpoint,
            operation: remoteOperation,
            duration_ms: durationMs,
            error: clampTextBytes(typeof payload.error === 'string' ? payload.error : JSON.stringify(payload.error), 480).text,
          };
        }
        const toolResult = payload?.result ?? null;
        const isError = toolResult?.isError === true;
        let resultPayload = null;
        if (toolResult?.structuredContent && Object.prototype.hasOwnProperty.call(toolResult.structuredContent, 'result')) {
          resultPayload = toolResult.structuredContent.result;
        } else if (toolResult) {
          resultPayload = toolResult;
        }
        const serialized = JSON.stringify(resultPayload);
        const clamped = clampTextBytes(serialized, PROXY_MAX_RESPONSE_BYTES);
        return {
          ok: !isError,
          isError,
          deployment: { deployment_id: target.deployment_id, app_url: target.app_url },
          endpoint,
          operation: remoteOperation,
          session_id: sessionId,
          duration_ms: durationMs,
          result: clamped.truncated ? { truncated: true, raw: clamped.text, note: `Response serialized size exceeded ${PROXY_MAX_RESPONSE_BYTES} bytes and was truncated.` } : resultPayload,
          truncated: clamped.truncated,
        };
      } catch (error) {
        return {
          ok: false,
          deployment: { deployment_id: target.deployment_id, app_url: target.app_url },
          endpoint,
          operation: remoteOperation,
          duration_ms: Date.now() - started,
          error: `Deployment proxy request failed: ${error instanceof Error ? (error.name === 'TimeoutError' ? `timed out after ${timeoutMs}ms` : error.message) : String(error)}`,
        };
      }
    },
  };

  return [...endpoints.map((entry) => entry.tool), proxyTool];
}
