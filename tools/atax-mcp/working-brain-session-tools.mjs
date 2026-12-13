/**
 * MCP operation definitions for the mandatory per-session Brain selection gate.
 * Register these in the existing visions module; do not add public MCP tools.
 */
import { WorkingBrainSessionError } from '../../shared/working-brain-session-contract.mjs';

const schema = (properties, required = []) => ({
  type: 'object', properties, required, additionalProperties: false,
});
const text = (description, maxLength) => ({ type: 'string', minLength: 1, maxLength, description });

export function createWorkingBrainSessionTools(service) {
  if (!service) throw new TypeError('Working Brain session service is required.');
  return [
    {
      name: 'atax_session_brain_options',
      description: 'Mandatory MCP session bootstrap: list available Temporary Working Brains and return the required explicit selection menu. Does not hydrate context.',
      scope: 'atax:read',
      inputSchema: schema({}),
      invoke: async (_args, db, principal, ctx = {}) => service.options({
        db,
        principal,
        sessionId: ctx.sessionId || ctx.clientSessionId,
      }),
    },
    {
      name: 'atax_session_brain_select',
      description: 'Select an existing Temporary Working Brain or create a new topic-specific Temporary Working Brain for this authenticated MCP session.',
      scope: 'atax:write',
      inputSchema: schema({
        working_brain_id: text('Existing Working Brain ID to select.', 160),
        create: {
          type: 'object',
          properties: {
            name: text('Human-readable topic-specific Brain name.', 120),
            description: text('What this Temporary Brain is for.', 1000),
            domain_tags: { type: 'array', maxItems: 24, items: text('Domain tag.', 80) },
          },
          required: ['name', 'description'],
          additionalProperties: false,
        },
      }),
      invoke: async (args, db, principal, ctx = {}) => {
        try {
          if (Boolean(args.create) === Boolean(args.working_brain_id)) {
            throw new WorkingBrainSessionError('invalid_brain_selection', 'Provide exactly one of working_brain_id or create.');
          }
          return await service.select({
            principal,
            sessionId: ctx.sessionId || ctx.clientSessionId,
            db,
            workingBrainId: args.working_brain_id || null,
            create: args.create || null,
          });
        } catch (error) {
          return {
            isError: true,
            content: [{ type: 'text', text: error instanceof Error ? error.message : 'Working Brain selection failed.' }],
            structuredContent: { result: { code: error.code || 'working_brain_selection_failed' } },
          };
        }
      },
    },
  ];
}
