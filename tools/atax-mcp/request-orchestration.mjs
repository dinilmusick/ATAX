/**
 * Canonical agent-facing request envelope.
 * Composes existing Cortex/domain-space and request-scoped context primitives.
 * It does not execute work, spawn agents, or replace specialized MCP operations.
 */
import { registerActionContext, retrieveContext } from './context-service.mjs';
import { domainSpaceTools } from './domain-space-tools.mjs';

const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const modes = new Set(['hydrate', 'work', 'inspect', 'continue']);

function unwrapToolResult(result) {
  if (result?.isError) throw new Error(result.content?.[0]?.text || 'Context hydration failed.');
  return result?.structuredContent?.result ?? result;
}

function findDomainOperation(name) {
  const entry = domainSpaceTools.find((tool) => tool.name === name);
  if (!entry || typeof entry.invoke !== 'function') throw new Error(`Required ATAX primitive is unavailable: ${name}`);
  return entry;
}

export async function ataxRequest({
  intent, mode = 'hydrate', request_id = null, context_ref = null,
  working_brain_id = null, entity_id = null, parent_id = null,
  domain_tags = [], hydration_stage = 'task_hydration',
  max_budget_chars = 12000, limit_per_type = 6,
  principal, db, env = {},
} = {}) {
  const query = typeof intent === 'string' ? intent.trim() : '';
  if (!query || query.length > 500) throw new TypeError('intent is required (maximum 500 characters).');
  if (!modes.has(mode)) throw new TypeError('mode must be hydrate, work, inspect, or continue.');
  const requestedId = request_id || context_ref?.action_id || null;
  if (requestedId && !uuidPattern.test(requestedId)) throw new TypeError('request_id must be a UUID.');
  if (mode === 'continue' && !requestedId) throw new TypeError('continue mode requires request_id or context_ref.');

  let requestId = requestedId;
  let envelope;
  if (requestId) {
    const prior = await retrieveContext({ action_id: requestId, principal, db, env });
    if (!prior?.ok) throw new Error(prior?.error || 'Request context is unavailable to this principal/client.');
    envelope = prior;
  } else {
    envelope = await registerActionContext({
      actionName: 'atax_request',
      actionArgs: { intent: query, mode, hydration_stage, entity_id, parent_id, domain_tags },
      actionResult: { request_type: 'canonical_agent_request', mode, lifecycle: 'hydrating' },
      semanticTags: domain_tags,
      workingBrainId: working_brain_id,
      principal, db, env,
    });
    requestId = envelope.action_id;
  }

  const wakeTool = findDomainOperation('atax_domain_space_wake');
  const packTool = findDomainOperation('atax_domain_space_context_pack');
  const wake = mode === 'continue' ? null : unwrapToolResult(await wakeTool.invoke({
    query, domain_tags, entity_id, parent_id, record_hebbian_edges: false,
    limit_per_type: Math.min(15, limit_per_type),
  }, db, principal, { env }));
  const context = mode === 'continue' ? null : unwrapToolResult(await packTool.invoke({
    query, domain_tags, entity_id, parent_id, hydration_stage,
    max_budget_chars, limit_per_type,
  }, db, principal, { env }));

  return {
    contract_version: 'atax-request-v1',
    request_id: requestId,
    mode,
    status: mode === 'continue' ? 'resumed' : 'hydrated',
    context_ref: envelope.context_ref || context_ref || {
      version: 'atax-context-v1', action_id: requestId,
      endpoint: 'atax_context_get', retrieval: 'lazy',
      expires_at: envelope.expires_at || null,
    },
    lineage: {
      request_id: requestId,
      working_brain_id: envelope.working_brain_id || working_brain_id || null,
      action_id: requestId,
    },
    provenance: {
      source: 'ATAX canonical MCP primitives',
      hydration: mode === 'continue' ? 'request_context_resume' : 'atax_domain_space_wake+atax_domain_space_context_pack',
      durable_store: envelope.storage || 'existing_context_ledger',
    },
    ...(wake ? { cortex: wake } : {}),
    ...(context ? { context } : {}),
    ...(mode === 'continue' ? { prior_request: envelope } : {}),
    next: mode === 'continue'
      ? ['atax_context_get', 'atax_request']
      : ['atax_context_get for lazy expansion', 'execute externally', 'persist evidence and verification'],
    execution_policy: 'ATAX does not spawn or schedule agents; the calling agent executes externally.',
  };
}

export const requestOrchestrationTool = {
  name: 'atax_request',
  description: 'Canonical agent-facing request entrypoint. Creates/resumes a principal-bound request envelope, composes existing Cortex wake and progressive context-pack primitives, and returns bounded model-ready context with durable request_id/context_ref lineage. Does not execute or schedule agents.',
  scope: 'atax:read',
  inputSchema: {
    type: 'object',
    properties: {
      intent: { type: 'string', minLength: 1, maxLength: 500 },
      mode: { type: 'string', enum: ['hydrate', 'work', 'inspect', 'continue'] },
      request_id: { type: 'string', maxLength: 36 },
      context_ref: { type: 'object' },
      working_brain_id: { type: 'string', maxLength: 160 },
      entity_id: { type: 'string', maxLength: 120 },
      parent_id: { type: 'string', maxLength: 120 },
      domain_tags: { type: 'array', maxItems: 20, items: { type: 'string', maxLength: 80 } },
      hydration_stage: { type: 'string', enum: ['orientation', 'task_hydration', 'execution_hydration', 'refresh'] },
      max_budget_chars: { type: 'integer', minimum: 1000, maximum: 60000 },
      limit_per_type: { type: 'integer', minimum: 1, maximum: 15 },
    },
    required: ['intent'],
    additionalProperties: false,
  },
  invoke: async (args, db, principal, ctx = {}) => {
    try { return await ataxRequest({ ...args, principal, db, env: ctx.env || {} }); }
    catch (error) {
      return { isError: true, content: [{ type: 'text', text: error instanceof Error ? error.message : 'ATAX request orchestration failed.' }] };
    }
  },
};
