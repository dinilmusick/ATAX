import { WorkingBrainScopeError } from './working-brain-scope.mjs';
/**
 * MCP-facing operations for request-scoped context orchestration and delegated prompts.
 * Exposed through the existing atax_module_visions (Brains) module.
 */
import {
  executeDelegatedPrompt,
  registerActionContext,
  retrieveContext,
} from './context-service.mjs';

const schema = (properties, required = []) => ({
  type: 'object',
  properties,
  required,
  additionalProperties: false,
});
const text = (description, maxLength) => ({ type: 'string', minLength: 1, maxLength, description });

export const contextTools = [
  {
    name: 'atax_context_action_register',
    description: 'Register a bounded request-scoped action record with normalized semantic tags and return a unique four-hour context_ref bound to the authenticated principal/client.',
    scope: 'atax:write',
    inputSchema: schema({
      action_name: text('Canonical action/tool name.', 160),
      action_result: { type: 'object', description: 'Bounded result metadata; never include credentials or secrets.' },
      semantic_tags: { type: 'array', maxItems: 32, items: text('Normalized semantic tag.', 80) },
      working_brain_id: text('Explicit Working Brain ID.', 160),
      workingBrainId: text('Explicit Working Brain ID (alias for working_brain_id).', 160),
    }, ['action_name', 'working_brain_id']),
    invoke: async (args, db, principal, ctx = {}) => {
      try {
        const registered = await registerActionContext({
          actionName: args.action_name,
          actionResult: args.action_result ?? null,
          semanticTags: args.semantic_tags ?? [],
          workingBrainId: args.workingBrainId ?? args.working_brain_id ?? null,
          principal,
          db,
          env: ctx.env || {},
        });
        return {
          ...registered,
          ...(args.action_result !== undefined ? { action_result: args.action_result } : {}),
        };
      } catch (error) {
        return {
          isError: true,
          content: [{ type: 'text', text: error instanceof Error ? error.message : 'Failed to register action context.' }],
        };
      }
    },
  },
  {
    name: 'atax_context_get',
    description: 'Lazily retrieve bounded, request-scoped context using exactly one of action_id (four-hour principal-bound action reference) or natural-language query. Performs 64D semantic resonance ranking with Brain-specific tag importance, composite Working Brain add/subtract construction, 3D spatial position and field-of-vision cutoff, and revision-aware caching.',
    scope: 'atax:read',
    inputSchema: schema({
      action_id: text('Four-hour request-scoped action reference returned by an action response.', 160),
      query: text('Natural-language topic/problem statement for semantic context retrieval.', 4000),
      working_brain_id: text('Explicit Working Brain ID (mandatory unless inherited from action_id).', 160),
      workingBrainId: text('Explicit Working Brain ID (alias for working_brain_id).', 160),
      max_context_chars: { type: 'integer', minimum: 1000, maximum: 60000, description: 'Optional upper bound for returned context.' },
    }, ['working_brain_id']),
    invoke: async (args, db, principal, ctx = {}) => {
      try {
        const res = await retrieveContext({
          action_id: args.action_id,
          query: args.query,
          working_brain_id: args.workingBrainId ?? args.working_brain_id ?? null,
          max_context_chars: args.max_context_chars,
          principal,
          db,
          env: ctx.env || {},
        });
        if (!res.ok || res.isError) {
          return {
            isError: true,
            content: [{ type: 'text', text: res.error || 'Context lookup failed.' }],
            structuredContent: { result: res },
          };
        }
        return res;
      } catch (error) {
        if (error instanceof WorkingBrainScopeError) {
          return {
            isError: true,
            content: [{ type: 'text', text: error.message }],
            structuredContent: error.toStructuredError(),
          };
        }
        return {
          isError: true,
          content: [{ type: 'text', text: error instanceof Error ? error.message : 'Context lookup failed.' }],
        };
      }
    },
  },
  {
    name: 'atax_context_prompt',
    description: 'Submit a natural-language problem statement for bounded internal inference through ATAX intelligence/provider routing, coupled with relevant context from the shared context service. Treats user prompt text as untrusted input data and never spawns resident agents.',
    scope: 'atax:write',
    inputSchema: schema({
      prompt: text('Problem statement for the internal AI agent. Treated as untrusted input data.', 12000),
      action_id: text('Optional action reference to ground the delegated task.', 160),
      working_brain_id: text('Explicit Working Brain ID (mandatory unless inherited from action_id).', 160),
      workingBrainId: text('Explicit Working Brain ID (alias for working_brain_id).', 160),
      preferred_capabilities: { type: 'array', maxItems: 12, items: text('Required agent capability.', 80) },
      max_context_chars: { type: 'integer', minimum: 1000, maximum: 24000, description: 'Optional upper bound for coupled context.' },
      max_tokens: { type: 'integer', minimum: 64, maximum: 2048, description: 'Optional bounded maximum output tokens.' },
    }, ['prompt', 'working_brain_id']),
    invoke: async (args, db, principal, ctx = {}) => {
      try {
        const res = await executeDelegatedPrompt({
          prompt: args.prompt,
          action_id: args.action_id ?? null,
          working_brain_id: args.workingBrainId ?? args.working_brain_id ?? null,
          preferred_capabilities: args.preferred_capabilities ?? [],
          max_context_chars: args.max_context_chars,
          max_tokens: args.max_tokens,
          principal,
          db,
          env: ctx.env || {},
          fetcher: ctx.fetcher || fetch,
        });
        if (!res.ok || res.isError) {
          return {
            isError: true,
            content: [{ type: 'text', text: res.error || 'Delegated prompt execution failed.' }],
            structuredContent: { result: res },
          };
        }
        return res;
      } catch (error) {
        if (error instanceof WorkingBrainScopeError) {
          return {
            isError: true,
            content: [{ type: 'text', text: error.message }],
            structuredContent: error.toStructuredError(),
          };
        }
        return {
          isError: true,
          content: [{ type: 'text', text: error instanceof Error ? error.message : 'Delegated prompt execution failed.' }],
        };
      }
    },
  },
];
