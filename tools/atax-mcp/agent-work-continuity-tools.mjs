/**
 * WorkSocket journal and context-budget MCP tool definitions.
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

export function createAgentWorkContinuityTools(service) {
  if (!service) throw new TypeError('Agent Work Continuity service is required.');
  return [
    {
      name: 'atax_work_socket_agent_journal_append',
      description: 'Append an immutable progress/handoff event for an agent run on a WorkSocket. Include completed, remaining, findings, blockers and next_action so a later agent can resume safely.',
      scope: 'atax:write',
      inputSchema: {
        type: 'object',
        properties: {
          ...socketSchema.properties,
          agent_id: { type: 'string', minLength: 1, maxLength: 160 },
          agent_run_id: { type: 'string', minLength: 1, maxLength: 160 },
          handoff_id: { type: 'string', maxLength: 160 },
          event_type: { type: 'string', enum: ['agent_started','progress','finding','blocker','budget_warning','handoff_prepared','agent_released','verification_result'] },
          status: { type: 'string', enum: ['started','in_progress','partially_completed','blocked','ready_for_handoff','completed','failed','cancelled'] },
          summary: { type: 'string', minLength: 1, maxLength: 4000 },
          completed: { type: 'array', items: { type: 'string', maxLength: 2000 } },
          remaining: { type: 'array', items: { type: 'string', maxLength: 2000 } },
          findings: { type: 'array', items: { type: 'string', maxLength: 2000 } },
          blockers: { type: 'array', items: { type: 'string', maxLength: 2000 } },
          next_action: { type: 'string', maxLength: 2000 },
          usage: { type: 'object' },
          metadata: { type: 'object' },
        },
        required: ['socket_type','socket_id','agent_id','agent_run_id','summary'],
      },
      invoke: async (args = {}, db = null, principal = null, ctx = {}) =>
        service.appendJournalEntry(args, contextFrom(ctx, db, principal)),
    },
    {
      name: 'atax_work_socket_agent_journal_get',
      description: 'Read a bounded, ordered, principal-scoped WorkSocket progress journal before resuming or delegating work.',
      scope: 'atax:read',
      inputSchema: {
        type: 'object',
        properties: {
          ...socketSchema.properties,
          after: { type: 'object', description: 'Stable continuation cursor returned by the previous page.' },
          limit: { type: 'integer', minimum: 1, maximum: 100, default: 30 },
        },
        required: ['socket_type','socket_id'],
      },
      invoke: async (args = {}, db = null, principal = null, ctx = {}) =>
        service.getJournal(args, contextFrom(ctx, db, principal)),
    },
    {
      name: 'atax_work_socket_agent_budget_checkpoint',
      description: 'Persist the context-token budget checkpoint for one agent run on one WorkSocket. Exhaustion requires checkpoint and claim release before any further execution.',
      scope: 'atax:write',
      inputSchema: {
        type: 'object',
        properties: {
          ...socketSchema.properties,
          agent_id: { type: 'string', minLength: 1, maxLength: 160 },
          agent_run_id: { type: 'string', minLength: 1, maxLength: 160 },
          max_tokens: { type: 'integer', minimum: 1 },
          consumed_tokens: { type: 'integer', minimum: 0, default: 0 },
          reserved_tokens: { type: 'integer', minimum: 0, default: 0 },
          warning_ratio: { type: 'number', exclusiveMinimum: 0, exclusiveMaximum: 1, default: 0.2 },
          accounting_mode: { type: 'string', enum: ['provider_reported','estimated','bounded_turn_fallback'] },
          metadata: { type: 'object' },
        },
        required: ['socket_type','socket_id','agent_id','agent_run_id','max_tokens'],
      },
      invoke: async (args = {}, db = null, principal = null, ctx = {}) =>
        service.checkpointBudget(args, contextFrom(ctx, db, principal)),
    },
  ];
}
