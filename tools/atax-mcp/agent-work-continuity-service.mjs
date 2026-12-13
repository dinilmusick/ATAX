/**
 * Durable WorkSocket continuity service and canonical Supabase RPC adapters.
 * There is deliberately no process-local persistence fallback.
 */
import {
  AGENT_WORK_CONTINUITY_VERSION,
  AgentWorkContinuityError,
  buildBoundedJournalSummary,
  buildContinuityHandoffEnvelope,
  buildDelegationGuidance,
  normalizeContextBudget,
  normalizeJournalEntry,
  normalizeSocketLevel,
} from '../../shared/agent-work-continuity-contract.mjs';

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export class AgentWorkContinuityServiceError extends Error {
  constructor(code, message, details = {}) {
    super(message);
    this.name = 'AgentWorkContinuityServiceError';
    this.code = code;
    this.details = details;
  }
}

function principalSubject(principal) {
  return principal?.id || principal?.subject || principal?.sub || null;
}

function requirePrincipal(principal) {
  const id = principalSubject(principal);
  if (!id || !String(id).trim()) {
    throw new AgentWorkContinuityServiceError(
      'principal_required',
      'Authenticated principal identity is required for durable continuity state.',
    );
  }
  return String(id).trim().slice(0, 160);
}

function requireAdapter(adapter, name) {
  if (typeof adapter !== 'function') {
    throw new AgentWorkContinuityServiceError(
      'adapter_not_implemented',
      'Durable adapter "' + name + '" is not wired.',
    );
  }
  return adapter;
}

function requireRpcDb(db) {
  if (!db || typeof db.rpc !== 'function') {
    throw new AgentWorkContinuityServiceError(
      'durable_storage_unavailable',
      'Canonical Supabase RPC transport is unavailable; refusing in-memory fallback.',
    );
  }
  return db;
}

function unwrapRpcResult(result, rpcName) {
  if (result && typeof result === 'object' && result.error) {
    throw new AgentWorkContinuityServiceError(
      'durable_storage_error',
      result.error.message || `Durable RPC "${rpcName}" failed.`,
      { rpcName },
    );
  }
  return result && typeof result === 'object' && Object.prototype.hasOwnProperty.call(result, 'data')
    ? result.data
    : result;
}

function normalizeCursor(input = {}) {
  const source = input?.after && typeof input.after === 'object' ? input.after : input;
  const beforeCreatedAt = source?.before_created_at ?? source?.beforeCreatedAt ?? null;
  const beforeEntryId = source?.before_entry_id ?? source?.beforeEntryId ?? null;
  if (beforeCreatedAt != null && (typeof beforeCreatedAt !== 'string' || !beforeCreatedAt.trim())) {
    throw new AgentWorkContinuityError('invalid_cursor', 'after.before_created_at must be an ISO timestamp string.');
  }
  if (beforeEntryId != null && (typeof beforeEntryId !== 'string' || !UUID_REGEX.test(beforeEntryId.trim()))) {
    throw new AgentWorkContinuityError('invalid_cursor', 'after.before_entry_id must be a valid UUID.');
  }
  if (!beforeCreatedAt && beforeEntryId) {
    throw new AgentWorkContinuityError('invalid_cursor', 'after.before_created_at is required when after.before_entry_id is supplied.');
  }
  return {
    before_created_at: beforeCreatedAt ? beforeCreatedAt.trim() : null,
    before_entry_id: beforeEntryId ? beforeEntryId.trim() : null,
  };
}

function normalizeJournalRow(row) {
  if (!row || typeof row !== 'object') return row;
  return {
    entry_id: row.entry_id ?? null,
    principal_id: row.principal_id ?? null,
    socket_type: row.work_socket_type ?? row.socket_type ?? null,
    socket_id: row.work_socket_id ?? row.socket_id ?? null,
    agent_id: row.agent_id ?? null,
    agent_run_id: row.agent_run_id ?? null,
    handoff_id: row.handoff_id ?? null,
    supersedes_entry_id: row.supersedes_entry_id ?? null,
    idempotency_key: row.idempotency_key ?? null,
    event_type: row.event_type ?? 'progress',
    status: row.status ?? 'in_progress',
    summary: row.summary ?? '',
    completed: Array.isArray(row.completed) ? row.completed : [],
    remaining: Array.isArray(row.remaining) ? row.remaining : [],
    findings: Array.isArray(row.findings) ? row.findings : [],
    blockers: Array.isArray(row.blockers) ? row.blockers : [],
    next_action: row.next_action ?? null,
    usage: row.usage && typeof row.usage === 'object' ? row.usage : {},
    metadata: row.metadata && typeof row.metadata === 'object' ? row.metadata : {},
    created_at: row.created_at instanceof Date ? row.created_at.toISOString() : (row.created_at ?? null),
    ...(row.idempotent_replay !== undefined ? { idempotent_replay: Boolean(row.idempotent_replay) } : {}),
  };
}

/**
 * Canonical Supabase Data API / PostgREST RPC adapters for WorkSocket
 * continuity journals and per-agent-run context budgets.
 */
export function createSupabaseContinuityAdapters() {
  return {
    async appendJournalEntry({ entry, db }) {
      const rpcDb = requireRpcDb(db);
      const raw = await rpcDb.rpc('atax_work_socket_agent_journal_append_v1', {
        entry_in: entry,
      });
      return normalizeJournalRow(unwrapRpcResult(raw, 'atax_work_socket_agent_journal_append_v1'));
    },

    async listJournalEntries({ principalId, socketType, socketId, after, limit, db }) {
      const rpcDb = requireRpcDb(db);
      const fetchLimit = Math.max(1, Math.min(100, Number(limit) || 30)) + 1;
      const raw = await rpcDb.rpc('atax_work_socket_agent_journal_list_v1', {
        principal_id_in: principalId,
        socket_type_in: socketType,
        socket_id_in: socketId,
        before_created_at_in: after?.before_created_at ?? null,
        before_entry_id_in: after?.before_entry_id ?? null,
        limit_in: fetchLimit,
      });
      const rows = unwrapRpcResult(raw, 'atax_work_socket_agent_journal_list_v1');
      return Array.isArray(rows) ? rows.map(normalizeJournalRow) : [];
    },

    async checkpointBudget({ principalId, socketType, socketId, agentId, agentRunId, budget, db }) {
      const rpcDb = requireRpcDb(db);
      const raw = await rpcDb.rpc('atax_work_socket_agent_budget_checkpoint_v1', {
        budget_in: {
          ...budget,
          principal_id: principalId,
          socket_type: socketType,
          socket_id: socketId,
          agent_id: agentId,
          agent_run_id: agentRunId,
        },
      });
      return unwrapRpcResult(raw, 'atax_work_socket_agent_budget_checkpoint_v1');
    },

    async getBudget({ principalId, socketType, socketId, agentRunId = null, db }) {
      const rpcDb = requireRpcDb(db);
      const raw = await rpcDb.rpc('atax_work_socket_agent_budget_get_v1', {
        principal_id_in: principalId,
        socket_type_in: socketType,
        socket_id_in: socketId,
        agent_run_id_in: agentRunId || null,
      });
      return unwrapRpcResult(raw, 'atax_work_socket_agent_budget_get_v1') || null;
    },
  };
}

export function createAgentWorkContinuityService(adapters = {}) {
  const service = {
    async appendJournalEntry(input, context = {}) {
      const appendAdapter = requireAdapter(adapters.appendJournalEntry, 'appendJournalEntry');
      const principalId = requirePrincipal(context.principal);
      const entry = normalizeJournalEntry(input);
      const saved = await appendAdapter({
        entry: { ...entry, principal_id: principalId },
        principal: context.principal,
        db: context.db,
      });
      return {
        contract_version: AGENT_WORK_CONTINUITY_VERSION,
        ok: true,
        append_only: true,
        entry: saved,
      };
    },

    async getJournal(input, context = {}) {
      const listAdapter = requireAdapter(adapters.listJournalEntries, 'listJournalEntries');
      const principalId = requirePrincipal(context.principal);
      const socketType = normalizeSocketLevel(input?.socket_type ?? input?.socketType);
      const socketId = String(input?.socket_id ?? input?.socketId ?? '').trim();
      if (!socketId || socketId.length > 160) {
        throw new TypeError('socket_id is required (maximum 160 characters).');
      }
      const limit = Math.max(1, Math.min(100, Number(input?.limit) || 30));
      const cursor = normalizeCursor(input);

      const rawRows = await listAdapter({
        principalId,
        socketType,
        socketId,
        after: cursor.before_created_at ? cursor : null,
        limit,
        principal: context.principal,
        db: context.db,
      });

      const list = Array.isArray(rawRows) ? rawRows.map(normalizeJournalRow) : [];
      const hasMore = list.length > limit;
      const entries = hasMore ? list.slice(0, limit) : list;
      const tail = entries.length ? entries[entries.length - 1] : null;
      const nextCursor =
        hasMore && tail?.created_at && tail?.entry_id
          ? { before_created_at: tail.created_at, before_entry_id: tail.entry_id }
          : null;

      return {
        contract_version: AGENT_WORK_CONTINUITY_VERSION,
        ok: true,
        socket_type: socketType,
        socket_id: socketId,
        limit,
        count: entries.length,
        has_more: hasMore,
        next_cursor: nextCursor,
        entries,
        bounded_summary: buildBoundedJournalSummary(entries, {
          maxEntries: Math.min(limit, 10),
          nextCursor,
        }),
        delegation_guidance: buildDelegationGuidance({ socketType, socketId }),
      };
    },

    async checkpointBudget(input, context = {}) {
      const checkpointAdapter = requireAdapter(adapters.checkpointBudget, 'checkpointBudget');
      const principalId = requirePrincipal(context.principal);
      const socketType = normalizeSocketLevel(input?.socket_type ?? input?.socketType);
      const socketId = String(input?.socket_id ?? input?.socketId ?? '').trim();
      const agentId = String(input?.agent_id ?? input?.agentId ?? '').trim();
      const agentRunId = String(input?.agent_run_id ?? input?.agentRunId ?? '').trim();
      if (!socketId || !agentId || !agentRunId) {
        throw new AgentWorkContinuityError(
          'invalid_field',
          'socket_id, agent_id, and agent_run_id are required for budget checkpoints.',
        );
      }

      const normalized = normalizeContextBudget(input);
      const deltaTokens =
        input?.delta_tokens != null || input?.deltaTokens != null
          ? Number(input.delta_tokens ?? input.deltaTokens)
          : null;
      if (deltaTokens !== null && (!Number.isSafeInteger(deltaTokens) || deltaTokens < 0)) {
        throw new AgentWorkContinuityError('invalid_budget', 'delta_tokens must be a non-negative safe integer.');
      }

      const parentSocketType = input?.parent_socket_type ?? input?.parentSocketType ?? null;
      const parentSocketId = input?.parent_socket_id ?? input?.parentSocketId ?? null;
      const parentAgentRunId = input?.parent_agent_run_id ?? input?.parentAgentRunId ?? null;
      const usageEventId = input?.usage_event_id ?? input?.usageEventId ?? null;

      const payload = {
        ...normalized,
        principal_id: principalId,
        ...(deltaTokens !== null ? { delta_tokens: deltaTokens } : {}),
        ...(usageEventId ? { usage_event_id: String(usageEventId).trim().slice(0, 160) } : {}),
        ...(parentSocketType ? { parent_socket_type: normalizeSocketLevel(parentSocketType) } : {}),
        ...(parentSocketId ? { parent_socket_id: String(parentSocketId).trim().slice(0, 160) } : {}),
        ...(parentAgentRunId ? { parent_agent_run_id: String(parentAgentRunId).trim().slice(0, 160) } : {}),
        metadata: input?.metadata && typeof input.metadata === 'object' ? input.metadata : {},
      };

      const saved = await checkpointAdapter({
        principalId,
        socketType,
        socketId,
        agentId,
        agentRunId,
        budget: payload,
        principal: context.principal,
        db: context.db,
      });

      const effectiveState = saved?.state || normalized.state;
      const exhausted = effectiveState === 'exhausted';
      const warning = effectiveState === 'handoff_recommended';

      return {
        contract_version: AGENT_WORK_CONTINUITY_VERSION,
        ok: true,
        budget: saved,
        stop_policy: {
          allow_new_execution: !exhausted && effectiveState !== 'closed',
          checkpoint_required: exhausted || warning,
          prepare_handoff: exhausted || warning,
          release_claim_required: exhausted,
          atomic_claim_bypass_permitted: false,
        },
        delegation_guidance: buildDelegationGuidance({
          socketType,
          socketId,
          remainingBudgetRatio: saved?.remaining_ratio ?? normalized.remaining_ratio,
          warningRatio: saved?.warning_ratio ?? normalized.warning_ratio,
        }),
      };
    },

    async getBudget(input, context = {}) {
      const getBudgetAdapter = requireAdapter(adapters.getBudget, 'getBudget');
      const principalId = requirePrincipal(context.principal);
      const socketType = normalizeSocketLevel(input?.socket_type ?? input?.socketType);
      const socketId = String(input?.socket_id ?? input?.socketId ?? '').trim();
      if (!socketId) throw new TypeError('socket_id is required.');
      const agentRunId = input?.agent_run_id ?? input?.agentRunId ?? null;
      return getBudgetAdapter({
        principalId,
        socketType,
        socketId,
        agentRunId,
        principal: context.principal,
        db: context.db,
      });
    },

    /**
     * Rehydrates bounded journal history, latest budget state, and universal
     * delegation guidance for a receiving agent before acquiring the canonical
     * atomic claim.
     */
    async prepareRecoveryContext({ socketType, socketId, limit = 15 } = {}, context = {}) {
      const journal = await service.getJournal(
        { socket_type: socketType, socket_id: socketId, limit },
        context,
      );
      let latestBudget = null;
      if (typeof adapters.getBudget === 'function') {
        latestBudget = await service.getBudget({ socket_type: socketType, socket_id: socketId }, context).catch(() => null);
      }
      return {
        contract_version: AGENT_WORK_CONTINUITY_VERSION,
        socket_type: journal.socket_type,
        socket_id: journal.socket_id,
        claim_required_before_execution: true,
        journal_read_before_claim: true,
        journal,
        latest_budget: latestBudget,
        delegation_guidance: buildDelegationGuidance({
          socketType: journal.socket_type,
          socketId: journal.socket_id,
          remainingBudgetRatio: latestBudget?.remaining_ratio ?? null,
        }),
      };
    },

    /**
     * Persists a durable journal checkpoint (and optional budget checkpoint)
     * prior to claim release, failure, timeout, cancellation, or budget-triggered
     * handoff.
     */
    async checkpointBeforeRelease(
      {
        socketType,
        socketId,
        agentId,
        agentRunId,
        handoffId = null,
        reason = 'agent_released',
        status = 'ready_for_handoff',
        summary,
        completed = [],
        remaining = [],
        findings = [],
        blockers = [],
        nextAction = null,
        usage = {},
        budget = null,
        metadata = {},
        idempotencyKey = null,
      } = {},
      context = {},
    ) {
      const eventType =
        reason === 'budget_warning'
          ? 'budget_warning'
          : reason === 'budget_exhausted' || reason === 'handoff_prepared'
            ? 'handoff_prepared'
            : 'agent_released';

      let budgetResult = null;
      if (budget && typeof adapters.checkpointBudget === 'function') {
        budgetResult = await service.checkpointBudget(
          {
            socket_type: socketType,
            socket_id: socketId,
            agent_id: agentId,
            agent_run_id: agentRunId,
            ...budget,
          },
          context,
        );
      }

      const journalResult = await service.appendJournalEntry(
        {
          socket_type: socketType,
          socket_id: socketId,
          agent_id: agentId,
          agent_run_id: agentRunId,
          handoff_id: handoffId,
          idempotency_key: idempotencyKey,
          event_type: eventType,
          status,
          summary,
          completed,
          remaining,
          findings,
          blockers,
          next_action: nextAction,
          usage,
          metadata: {
            ...metadata,
            release_reason: reason,
            ...(budgetResult?.budget ? { budget_state: budgetResult.budget.state } : {}),
          },
        },
        context,
      );

      return {
        ok: true,
        journal: journalResult,
        budget: budgetResult,
      };
    },

    guidance(input = {}) {
      return buildDelegationGuidance(input);
    },

    buildHandoff(input = {}) {
      return buildContinuityHandoffEnvelope(input);
    },
  };

  return service;
}
