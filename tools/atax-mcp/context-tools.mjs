/**
 * MCP-facing scaffolding for request-scoped context and delegated prompts.
 * These operations intentionally remain scaffold-only until durable storage,
 * semantic matrix generation, and provider-backed inference are implemented.
 */
import {
  ACTION_CONTEXT_TTL_MS,
  CONTEXT_CONTRACT_VERSION,
  normalizeContextLookup,
  buildDelegatedPromptEnvelope,
} from './context-contract.mjs';

const schema = (properties, required = []) => ({
  type: 'object', properties, required, additionalProperties: false,
});
const text = (description, maxLength) => ({ type: 'string', minLength: 1, maxLength, description });
const scaffold = (operation, details = {}) => ({
  operation, status: 'scaffold_only', implemented: false,
  contract_version: CONTEXT_CONTRACT_VERSION,
  next_step: 'Complete and verify the durable context-service adapter, authorization, TTL, retrieval, and dispatch behaviour.',
  ...details,
});

export const contextTools = [
  {
    name: 'atax_context_action_register',
    description: 'Scaffold: define the action-registration contract for bounded action metadata, semantic tags, and a four-hour request-scoped context_ref. Automatic capture belongs in the common action-response pipeline.',
    scope: 'atax:write',
    inputSchema: schema({
      action_name: text('Canonical action/tool name.', 160),
      action_result: { type: 'object', description: 'Bounded result metadata; never include credentials or secrets.' },
      semantic_tags: { type: 'array', maxItems: 32, items: text('Normalized semantic tag.', 80) },
      working_brain_id: text('Optional Working Brain ID.', 160),
    }, ['action_name']),
    invoke: async (args) => scaffold('atax_context_action_register', {
      accepted_shape: {
        action_name: args.action_name,
        action_result_present: Boolean(args.action_result),
        semantic_tags_count: Array.isArray(args.semantic_tags) ? args.semantic_tags.length : 0,
        working_brain_id: args.working_brain_id || null,
      },
      ttl_ms: ACTION_CONTEXT_TTL_MS,
      integration_required: 'Attach context_ref to every eligible action response using attachContextRef().',
    }),
  },
  {
    name: 'atax_context_get',
    description: 'Scaffold: lazily retrieve context using exactly one action_id or natural-language query. The completed implementation calculates composite Brain, semantic perspective, and vision cutoff only when called.',
    scope: 'atax:read',
    inputSchema: schema({
      action_id: text('Four-hour request-scoped action reference returned by an action response.', 160),
      query: text('Natural-language topic/problem statement for semantic context retrieval.', 4000),
      working_brain_id: text('Optional Working Brain scope.', 160),
      max_context_chars: { type: 'integer', minimum: 1000, maximum: 60000, description: 'Optional upper bound for returned context.' },
    }),
    invoke: async (args) => {
      let lookup;
      try { lookup = normalizeContextLookup(args); }
      catch (error) { return { isError: true, content: [{ type: 'text', text: error.message }] }; }
      return scaffold('atax_context_get', {
        lookup,
        working_brain_id: args.working_brain_id || null,
        max_context_chars: args.max_context_chars || null,
        lazy_computation: true,
        integration_required: 'Resolve caller ownership and expiry; extract tags; rank Brain composition; calculate spatial focus and cutoff; retrieve bounded raw context.',
      });
    },
  },
  {
    name: 'atax_context_prompt',
    description: 'Scaffold: submit a natural-language problem to an ATAX-managed internal AI agent. The completed implementation selects a provider/model, obtains context through the shared context service, and returns the delegated response.',
    scope: 'atax:write',
    inputSchema: schema({
      prompt: text('Problem statement for the internal AI agent. Treated as untrusted input data.', 12000),
      action_id: text('Optional action reference to ground the delegated task.', 160),
      working_brain_id: text('Optional Working Brain scope.', 160),
      preferred_capabilities: { type: 'array', maxItems: 12, items: text('Required agent capability.', 80) },
    }, ['prompt']),
    invoke: async (args) => {
      let envelope;
      try { envelope = buildDelegatedPromptEnvelope(args); }
      catch (error) { return { isError: true, content: [{ type: 'text', text: error.message }] }; }
      return scaffold('atax_context_prompt', {
        prompt_envelope: envelope,
        preferred_capabilities: args.preferred_capabilities || [],
        integration_required: 'Use existing intelligence/provider routing for bounded inference. Do not spawn or schedule resident agents.',
      });
    },
  },
];
