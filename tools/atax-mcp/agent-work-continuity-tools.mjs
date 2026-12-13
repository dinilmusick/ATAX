/**
 * WorkSocket journal and context-budget MCP tool definitions.
 * Registered under the existing `atax_module_worksockets` module with canonical
 * scope enforcement (`atax:read` / `atax:write`).
 * The tools expose durable continuity primitives only; they never spawn agents.
 */
const SOCKET_TYPES = ['vision', 'goal', 'task'];
const socketSchema = {
  type: 'object',
  properties: {
    socket_type: { type: 'string', enum: SOCKET_TYPES },
    socket_id: { type: 'string', minLength: 1, maxLength: 160 },
  },
  required: ['socket_type', 'socket_id'],
};

function contextFrom(envOrContext = {}, db = null, principal = null) {
  const source = envOrContext && typeof envOrContext === 'object' ? envOrContext : {};
  return { db: db ?? source.db ?? null, principal: principal ?? source.principal ?? null };
}

function formatToolError(error, fallbackMessage) {
  return {
    isError: true,
    content: [{ type: 'text', text: error instanceof Error ? error.message : fallbackMessage }],
    structuredContent: {
      result: {
        ok: false,
        code: error?.code || 'agent_work_continuity_error',
        error: error instanceof Error ? error.message : fallbackMessage,
      },
    },
  };
}

export function createAgentWorkContinuityTools(service) {
  if (!service) throw new TypeError('Agent Work Continuity service is required.');
  return [
    {
      name: 'atax_work_socket_agent_journal_append',
      description:
        'Append an immutable, principal-scoped progress/handoff event for an agent run on a WorkSocket. Include completed, remaining, findings, blockers, usage, handoff_id, and next_action so a later agent can resume safely without overwriting prior progress.',
      scope: 'atax:write',
      inputSchema: {
        type: 'object',
        properties: {
          ...socketSchema.properties,
          agent_id: { type: 'string', minLength: 1, maxLength: 160 },
          agent_run_id: { type: 'string', minLength: 1, maxLength: 160 },
          handoff_id: { type: 'string', maxLength: 160 },
          supersedes_entry_id: { type: 'string', maxLength: 64, description: 'Optional UUID of a prior entry this append-only correction supersedes.' },
          idempotency_key: { type: 'string', maxLength: 160, description: 'Optional idempotency key to prevent duplicate appends on retry.' },
          event_type: {
            type: 'string',
            enum: ['agent_started', 'progress', 'finding', 'blocker', 'budget_warning', 'handoff_prepared', 'agent_released', 'verification_result'],
          },
          status: {
            type: 'string',
            enum: ['started', 'in_progress', 'partially_completed', 'blocked', 'ready_for_handoff', 'completed', 'failed', 'cancelled'],
          },
          summary: { type: 'string', minLength: 1, maxLength: 4000 },
          completed: { type: 'array', maxItems: 30, items: { type: 'string', maxLength: 2000 } },
          remaining: { type: 'array', maxItems: 30, items: { type: 'string', maxLength: 2000 } },
          findings: { type: 'array', maxItems: 30, items: { type: 'string', maxLength: 2000 } },
          blockers: { type: 'array', maxItems: 30, items: { type: 'string', maxLength: 2000 } },
          next_action: { type: 'string', maxLength: 2000 },
          usage: { type: 'object' },
          metadata: { type: 'object' },
        },
        required: ['socket_type', 'socket_id', 'agent_id', 'agent_run_id', 'summary'],
        additionalProperties: false,
      },
      invoke: async (args = {}, db = null, principal = null, ctx = {}) => {
        try {
          return await service.appendJournalEntry(args, contextFrom(ctx, db, principal));
        } catch (error) {
          return formatToolError(error, 'Failed to append WorkSocket agent journal entry.');
        }
      },
    },
    {
      name: 'atax_work_socket_agent_journal_get',
      description:
        'Read a bounded, deterministically paginated, principal-scoped WorkSocket progress journal before claiming, resuming, or delegating work.',
      scope: 'atax:read',
      inputSchema: {
        type: 'object',
        properties: {
          ...socketSchema.properties,
          after: {
            type: 'object',
            description: 'Stable continuation cursor { before_created_at, before_entry_id } returned by the previous page.',
            properties: {
              before_created_at: { type: 'string', maxLength: 80 },
              before_entry_id: { type: 'string', maxLength: 64 },
            },
            additionalProperties: false,
          },
          limit: { type: 'integer', minimum: 1, maximum: 100, default: 30 },
        },
        required: ['socket_type', 'socket_id'],
        additionalProperties: false,
      },
      invoke: async (args = {}, db = null, principal = null, ctx = {}) => {
        try {
          return await service.getJournal(args, contextFrom(ctx, db, principal));
        } catch (error) {
          return formatToolError(error, 'Failed to read WorkSocket agent journal.');
        }
      },
    },
    {
      name: 'atax_work_socket_agent_budget_checkpoint',
      description:
        'Persist the per-agent-run, per-WorkSocket context-token budget checkpoint. At the warning threshold prepare handoff; at exhaustion stop initiating further execution, checkpoint, and release the claim through the canonical lease lifecycle.',
      scope: 'atax:write',
      inputSchema: {
        type: 'object',
        properties: {
          ...socketSchema.properties,
          agent_id: { type: 'string', minLength: 1, maxLength: 160 },
          agent_run_id: { type: 'string', minLength: 1, maxLength: 160 },
          max_tokens: { type: 'integer', minimum: 1 },
          consumed_tokens: { type: 'integer', minimum: 0, default: 0 },
          delta_tokens: { type: 'integer', minimum: 0 },
          reserved_tokens: { type: 'integer', minimum: 0, default: 0 },
          warning_ratio: { type: 'number', exclusiveMinimum: 0, exclusiveMaximum: 1, default: 0.2 },
          accounting_mode: { type: 'string', enum: ['provider_reported', 'estimated', 'bounded_turn_fallback'] },
          state: { type: 'string', enum: ['within_budget', 'handoff_recommended', 'exhausted', 'closed'] },
          usage_event_id: { type: 'string', maxLength: 160, description: 'Optional idempotency ID for deduplicating token usage increments.' },
          parent_socket_type: { type: 'string', enum: SOCKET_TYPES },
          parent_socket_id: { type: 'string', maxLength: 160 },
          parent_agent_run_id: { type: 'string', maxLength: 160 },
          parent_remaining_tokens: { type: 'integer', minimum: 0 },
          metadata: { type: 'object' },
        },
        required: ['socket_type', 'socket_id', 'agent_id', 'agent_run_id', 'max_tokens'],
        additionalProperties: false,
      },
      invoke: async (args = {}, db = null, principal = null, ctx = {}) => {
        try {
          return await service.checkpointBudget(args, contextFrom(ctx, db, principal));
        } catch (error) {
          return formatToolError(error, 'Failed to checkpoint WorkSocket agent context budget.');
        }
      },
    },
  ];
}
