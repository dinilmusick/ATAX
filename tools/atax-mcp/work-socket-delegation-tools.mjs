/**
 * MCP tool definitions for WorkSocket delegation, append-only progress checkpoints,
 * authoritative context-budget checks, bounded continuation hydration, and former-lease handoffs.
 *
 * Prefix Routing (`shared/atax-module-registry.mjs`):
 * - All `atax_work_socket_*` tools route inside `atax_module_worksockets`.
 * - ATAX never spawns, schedules, or hosts agents; external orchestrators own agent assignment.
 */
import {
  createCanonicalWorkSocketDelegationAdapters,
  createWorkSocketDelegationService,
  WorkSocketDelegationError,
} from './work-socket-delegation-service.mjs';

function buildService(db, principal, ctx = {}, workingBrainId = null) {
  if (ctx?.env?.__workSocketDelegationService) {
    return ctx.env.__workSocketDelegationService;
  }
  const adapters = ctx?.env?.__workSocketDelegationAdapters
    || createCanonicalWorkSocketDelegationAdapters({
      db,
      principal,
      workingBrainId,
    });
  return createWorkSocketDelegationService(adapters);
}

function wrapError(error) {
  if (error instanceof WorkSocketDelegationError) {
    return {
      isError: true,
      content: [{ type: 'text', text: `[${error.code}] ${error.message}` }],
      structuredContent: {
        error: {
          code: error.code,
          message: error.message,
          details: error.details || {},
        },
      },
    };
  }
  return {
    isError: true,
    content: [{ type: 'text', text: error instanceof Error ? error.message : 'WorkSocket delegation operation failed.' }],
  };
}

const CHECKPOINT_SCHEMA = {
  type: 'object',
  properties: {
    agentId: { type: 'string', minLength: 1, maxLength: 160 },
    sessionId: { type: 'string', maxLength: 160 },
    status: { type: 'string', enum: ['in_progress', 'partially_completed', 'blocked', 'ready_for_handoff', 'completed'] },
    summary: { type: 'string', minLength: 1, maxLength: 3000 },
    completed: { type: 'array', maxItems: 32, items: { type: 'string', maxLength: 1000 } },
    remaining: { type: 'array', maxItems: 32, items: { type: 'string', maxLength: 1000 } },
    findings: { type: 'array', maxItems: 32, items: { type: 'string', maxLength: 1000 } },
    blockers: { type: 'array', maxItems: 32, items: { type: 'string', maxLength: 1000 } },
    evidenceRefs: { type: 'array', maxItems: 32, items: { type: 'string', maxLength: 1000 } },
    nextAction: { type: 'string', maxLength: 1200 },
    handoffReason: { type: 'string', maxLength: 500 },
    recordedAt: { type: 'string', maxLength: 60 },
  },
  required: ['agentId', 'summary'],
};

const PROVIDER_USAGE_SCHEMA = {
  type: 'object',
  properties: {
    provider: { type: 'string', maxLength: 80 },
    modelId: { type: 'string', maxLength: 120 },
    inputTokens: { type: 'integer', minimum: 0 },
    outputTokens: { type: 'integer', minimum: 0 },
    totalTokens: { type: 'integer', minimum: 0 },
    maxTokens: { type: 'integer', minimum: 0 },
  },
};

export const ataxWorkSocketDelegationInspectTool = {
  name: 'atax_work_socket_delegation_inspect',
  description: 'Inspect a WorkSocket snapshot, authoritative server-side context budget, bounded append-only progress journal, and deterministic delegation guidance.',
  scope: 'atax:read',
  inputSchema: {
    type: 'object',
    properties: {
      socketId: { type: 'string', minLength: 1, maxLength: 160 },
      workingBrainId: { type: 'string', maxLength: 160 },
      journalLimit: { type: 'integer', minimum: 1, maximum: 50 },
      modality: { type: 'string', enum: ['conversation', 'planning', 'work'] },
      providerUsage: PROVIDER_USAGE_SCHEMA,
    },
    required: ['socketId'],
    additionalProperties: false,
  },
  invoke: async (args = {}, db = null, principal = null, ctx = {}) => {
    try {
      const service = buildService(db, principal, ctx, args.workingBrainId || null);
      return await service.inspect(args.socketId, {
        principalId: principal?.id ?? null,
        workingBrainId: args.workingBrainId ?? null,
        journalLimit: args.journalLimit,
        modality: args.modality ?? null,
        providerUsage: args.providerUsage ?? null,
      });
    } catch (error) {
      return wrapError(error);
    }
  },
};

export const ataxWorkSocketDelegationBudgetCheckTool = {
  name: 'atax_work_socket_delegation_budget_check',
  description: 'Evaluate conservative UTF-8 byte upper-bound context-budget admission (plus optional provider usage guard) against server-persisted socket_task_budgets.',
  scope: 'atax:read',
  inputSchema: {
    type: 'object',
    properties: {
      socketId: { type: 'string', minLength: 1, maxLength: 160 },
      direction: { type: 'string', enum: ['input', 'output'] },
      payload: {},
      kind: { type: 'string', enum: ['text', 'tool'] },
      workingBrainId: { type: 'string', maxLength: 160 },
      providerUsage: PROVIDER_USAGE_SCHEMA,
    },
    required: ['socketId'],
    additionalProperties: false,
  },
  invoke: async (args = {}, db = null, principal = null, ctx = {}) => {
    try {
      const service = buildService(db, principal, ctx, args.workingBrainId || null);
      return await service.evaluateBudget({
        socketId: args.socketId,
        direction: args.direction || 'input',
        payload: args.payload ?? '',
        kind: args.kind || 'text',
        providerUsage: args.providerUsage ?? null,
        principalId: principal?.id ?? null,
        workingBrainId: args.workingBrainId ?? null,
      });
    } catch (error) {
      return wrapError(error);
    }
  },
};

export const ataxWorkSocketDelegationCheckpointTool = {
  name: 'atax_work_socket_delegation_checkpoint',
  description: 'Persist an append-only progress checkpoint under the active claim and fencing token (via canonical task_ledger_heartbeat_claim) without releasing the claim.',
  scope: 'atax:write',
  inputSchema: {
    type: 'object',
    properties: {
      socketId: { type: 'string', minLength: 1, maxLength: 160 },
      agentId: { type: 'string', minLength: 1, maxLength: 160 },
      sessionId: { type: 'string', maxLength: 160 },
      claimToken: { type: 'string', minLength: 1, maxLength: 160 },
      checkpoint: CHECKPOINT_SCHEMA,
      leaseSeconds: { type: 'integer', minimum: 30, maximum: 90 },
      modality: { type: 'string', enum: ['conversation', 'planning', 'work'] },
      workingBrainId: { type: 'string', maxLength: 160 },
      providerUsage: PROVIDER_USAGE_SCHEMA,
    },
    required: ['socketId', 'agentId', 'claimToken', 'checkpoint'],
    additionalProperties: false,
  },
  invoke: async (args = {}, db = null, principal = null, ctx = {}) => {
    try {
      const service = buildService(db, principal, ctx, args.workingBrainId || null);
      return await service.checkpoint({
        ...args,
        principalId: principal?.id ?? null,
      });
    } catch (error) {
      return wrapError(error);
    }
  },
};

export const ataxWorkSocketDelegationHandoffTool = {
  name: 'atax_work_socket_delegation_handoff',
  description: 'Execute the voluntary fenced handoff lifecycle: validate claim, persist append-only checkpoint, confirm persistence, release claim via task_ledger_release_claim, and return a bounded external continuation envelope. Never spawns agents.',
  scope: 'atax:write',
  inputSchema: {
    type: 'object',
    properties: {
      socketId: { type: 'string', minLength: 1, maxLength: 160 },
      agentId: { type: 'string', minLength: 1, maxLength: 160 },
      sessionId: { type: 'string', maxLength: 160 },
      claimToken: { type: 'string', minLength: 1, maxLength: 160 },
      checkpoint: CHECKPOINT_SCHEMA,
      acceptance: { type: 'array', maxItems: 32, items: { type: 'string', maxLength: 1000 } },
      dependencies: { type: 'array', maxItems: 32, items: { type: 'string', maxLength: 160 } },
      releaseStatus: { type: 'string', enum: ['queued', 'blocked', 'abandoned'] },
      reason: { type: 'string', maxLength: 500 },
      modality: { type: 'string', enum: ['conversation', 'planning', 'work'] },
      workingBrainId: { type: 'string', maxLength: 160 },
      journalLimit: { type: 'integer', minimum: 1, maximum: 50 },
      providerUsage: PROVIDER_USAGE_SCHEMA,
    },
    required: ['socketId', 'agentId', 'claimToken', 'checkpoint'],
    additionalProperties: false,
  },
  invoke: async (args = {}, db = null, principal = null, ctx = {}) => {
    try {
      const service = buildService(db, principal, ctx, args.workingBrainId || null);
      return await service.checkpointAndPrepareHandoff({
        ...args,
        principalId: principal?.id ?? null,
      });
    } catch (error) {
      return wrapError(error);
    }
  },
};

export const ataxWorkSocketDelegationContinuationTool = {
  name: 'atax_work_socket_delegation_continuation',
  description: 'Lazily retrieve bounded continuation context (relationships, latest checkpoint, bounded append-only journal, acceptance criteria, dependencies, authoritative budget, and independent verification gate) for an incoming transient agent.',
  scope: 'atax:read',
  inputSchema: {
    type: 'object',
    properties: {
      socketId: { type: 'string', minLength: 1, maxLength: 160 },
      workingBrainId: { type: 'string', maxLength: 160 },
      journalLimit: { type: 'integer', minimum: 1, maximum: 50 },
      afterTimestamp: { type: 'string', maxLength: 60 },
      providerUsage: PROVIDER_USAGE_SCHEMA,
    },
    required: ['socketId'],
    additionalProperties: false,
  },
  invoke: async (args = {}, db = null, principal = null, ctx = {}) => {
    try {
      const service = buildService(db, principal, ctx, args.workingBrainId || null);
      return await service.getContinuationContext(args.socketId, {
        principalId: principal?.id ?? null,
        workingBrainId: args.workingBrainId ?? null,
        journalLimit: args.journalLimit,
        afterTimestamp: args.afterTimestamp ?? null,
        providerUsage: args.providerUsage ?? null,
      });
    } catch (error) {
      return wrapError(error);
    }
  },
};

export const ataxWorkSocketFormerLeaseHandoffTool = {
  name: 'atax_work_socket_former_lease_handoff',
  description: 'Append a bounded former-lease handoff note via task_ledger_record_handoff ONLY after a claim/lease has been lost or fenced out. Refuses active claims.',
  scope: 'atax:write',
  inputSchema: {
    type: 'object',
    properties: {
      socketId: { type: 'string', minLength: 1, maxLength: 160 },
      previousAgentId: { type: 'string', minLength: 1, maxLength: 160 },
      previousClaimToken: { type: 'string', minLength: 1, maxLength: 160 },
      handoffNote: { type: 'string', minLength: 1, maxLength: 2000 },
      checkpoint: CHECKPOINT_SCHEMA,
      context: { type: 'object' },
      workingBrainId: { type: 'string', maxLength: 160 },
    },
    required: ['socketId', 'previousAgentId', 'previousClaimToken', 'handoffNote'],
    additionalProperties: false,
  },
  invoke: async (args = {}, db = null, principal = null, ctx = {}) => {
    try {
      const service = buildService(db, principal, ctx, args.workingBrainId || null);
      return await service.recordLostLeaseHandoff({
        ...args,
        principalId: principal?.id ?? null,
      });
    } catch (error) {
      return wrapError(error);
    }
  },
};

export const workSocketDelegationTools = [
  ataxWorkSocketDelegationInspectTool,
  ataxWorkSocketDelegationBudgetCheckTool,
  ataxWorkSocketDelegationCheckpointTool,
  ataxWorkSocketDelegationHandoffTool,
  ataxWorkSocketDelegationContinuationTool,
  ataxWorkSocketFormerLeaseHandoffTool,
];
