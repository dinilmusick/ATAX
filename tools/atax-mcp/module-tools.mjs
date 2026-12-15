import { ATAX_MODULES, ATAX_EXCLUDED_MCP_TOOLS } from '../../shared/atax-module-registry.mjs';
import { DIRECT_CAPABILITY_EXECUTION_DENIED_TOOLS } from '../../shared/stock-capabilities.mjs';

const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);

function moduleMatches(module, name) {
  return module.toolNames.includes(name) || module.toolPrefixes.some((prefix) => name.startsWith(prefix));
}

function canonicalizeForRevision(value) {
  if (value === null || typeof value !== 'object') return value;
  if (Array.isArray(value)) return value.map(canonicalizeForRevision);
  const out = {};
  for (const key of Object.keys(value).sort()) {
    if (key === 'fetchedAt' || key === 'latencyMs') continue;
    out[key] = canonicalizeForRevision(value[key]);
  }
  return out;
}

async function computeStateRevision(moduleId, sources) {
  const serialized = JSON.stringify({ moduleId, sources: canonicalizeForRevision(sources) });
  if (typeof crypto !== 'undefined' && crypto.subtle && typeof crypto.subtle.digest === 'function') {
    const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(serialized));
    const hex = [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
    return `rev-${hex.slice(0, 16)}`;
  }
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b9;
  for (let i = 0; i < serialized.length; i += 1) {
    const ch = serialized.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 0x01000193) >>> 0;
    h2 = Math.imul(h2 ^ ch, 0x85ebca6b) >>> 0;
  }
  return `rev-${h1.toString(16).padStart(8, '0')}${h2.toString(16).padStart(8, '0')}`;
}

function unwrapToolResult(response) {
  if (response?.isError) {
    return { status: 'unavailable', error: response.content?.[0]?.text || 'Operation unavailable' };
  }
  if (response?.structuredContent && Object.prototype.hasOwnProperty.call(response.structuredContent, 'result')) {
    return { status: 'available', data: response.structuredContent.result };
  }
  const raw = response?.content?.find((item) => item.type === 'text')?.text;
  if (typeof raw === 'string') {
    try { return { status: 'available', data: JSON.parse(raw) }; } catch { return { status: 'available', data: raw }; }
  }
  return { status: 'available', data: response };
}

export function createModuleTools({ tools, invokeTool, canUseScope }) {
  const excluded = new Set([...ATAX_EXCLUDED_MCP_TOOLS, ...DIRECT_CAPABILITY_EXECUTION_DENIED_TOOLS]);
  const eligibleTools = tools.filter((entry) => !excluded.has(entry.name));
  const claimed = new Set();
  const modules = ATAX_MODULES.map((module) => {
    let operations = eligibleTools.filter((entry) => moduleMatches(module, entry.name));
    if (module.fallback) operations = eligibleTools.filter((entry) => !claimed.has(entry.name));
    for (const entry of operations) claimed.add(entry.name);
    const operationMap = new Map(operations.map((entry) => [entry.name, entry]));
    return {
      name: module.toolName,
      description: module.description + ' Supports operations.list, state.get, and the registered operations listed by this module.',
      scope: 'atax:read',
      inputSchema: {
        type: 'object',
        properties: {
          operation: { type: 'string', minLength: 1, maxLength: 160, description: 'state.get, operations.list, or an exact registered operation name.' },
          input: { type: 'object', description: 'Arguments for the selected registered operation.' },
        },
        required: ['operation'],
        additionalProperties: false,
      },
      invoke: async (args, _db, principal, context = {}) => {
        if (!isObject(args) || typeof args.operation !== 'string') {
          return { isError: true, content: [{ type: 'text', text: 'A module operation is required.' }] };
        }
        const visibleOperations = [...operationMap.values()]
          .filter((entry) => canUseScope(principal, entry.scope))
          .map(({ name, description, inputSchema, scope }) => ({ name, description, inputSchema, scope }));
        if (args.operation === 'operations.list') {
          return { moduleId: module.id, operations: [
            { name: 'state.get', description: 'Fetch this module frontend-state snapshot.' },
            { name: 'operations.list', description: 'List operations authorized for this principal.' },
            ...visibleOperations,
          ] };
        }
        if (args.operation === 'state.get') {
          const sources = {};
          for (const toolName of module.stateTools) {
            const entry = operationMap.get(toolName);
            if (!entry || !canUseScope(principal, entry.scope)) {
              sources[toolName] = { status: 'unavailable', reason: 'No registered read operation is available for this module state source.' };
              continue;
            }
            const result = await invokeTool(toolName, {}, principal, context.env, context.fetcher, { skipEnvelope: true, sessionId: context.sessionId, clientSessionId: context.clientSessionId, executionCtx: context.executionCtx });
            sources[toolName] = unwrapToolResult(result);
          }
          const statuses = Object.values(sources).map((source) => source.status);
          const status = statuses.length && statuses.every((value) => value === 'available')
            ? 'ready'
            : statuses.some((value) => value === 'available') ? 'partial' : 'unavailable';
          const revision = status === 'unavailable' ? null : await computeStateRevision(module.id, sources);
          return {
            moduleId: module.id,
            status,
            revision,
            fetchedAt: new Date().toISOString(),
            data: sources,
            availableOperations: ['state.get', 'operations.list', ...visibleOperations.map((entry) => entry.name)],
            frontendStatePath: module.frontendStatePath,
            note: revision
              ? 'This snapshot is assembled from authorized canonical MCP read operations with a deterministic content revision.'
              : 'All backing read sources for this module are currently unavailable.',
          };
        }
        if (DIRECT_CAPABILITY_EXECUTION_DENIED_TOOLS.includes(args.operation)) {
          return {
            isError: true,
            content: [{
              type: 'text',
              text: 'WORKFLOW_ONLY_EXECUTION_REQUIRED: Direct isolated capability endpoint execution is disabled. Compose and execute a Capability Workflow instead (atax_workflow_compose + atax_workflow_execute).',
            }],
          };
        }
        const entry = operationMap.get(args.operation);
        if (!entry) {
          return { isError: true, content: [{ type: 'text', text: 'Unknown operation for this module. Call operations.list to discover registered operations.' }] };
        }
        if (!canUseScope(principal, entry.scope)) {
          return { isError: true, content: [{ type: 'text', text: 'Principal or scope not authorized for this operation.' }] };
        }
        const input = args.input === undefined ? {} : args.input;
        if (!isObject(input)) {
          return { isError: true, content: [{ type: 'text', text: 'Operation input must be an object.' }] };
        }
        if (args.operation === 'atax_upsert_node' && input.autoDecompose === true) {
          return { isError: true, content: [{ type: 'text', text: 'ATAX does not spawn or schedule agents; autoDecompose must be false.' }] };
        }
        const safeInput = args.operation === 'atax_upsert_node'
          ? { ...input, autoDecompose: false }
          : input;
        const delegated = await invokeTool(entry.name, safeInput, principal, context.env, context.fetcher, { skipEnvelope: true, executionCtx: context.executionCtx, sessionId: context.sessionId, clientSessionId: context.clientSessionId });
        if (delegated?.isError) return delegated;
        return delegated?.structuredContent && Object.prototype.hasOwnProperty.call(delegated.structuredContent, 'result')
          ? delegated.structuredContent.result
          : delegated;
      },
    };
  });
  return modules;
}
