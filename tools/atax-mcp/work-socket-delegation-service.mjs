/**
 * WorkSocket delegation and context-budget service.
 * Reuses canonical Supabase persistence (public.task_events, public.socket_task_budgets,
 * public.socket_usage_events, public.socket_overflow_reports) and canonical fenced RPCs
 * (task_ledger_check_claim, task_ledger_heartbeat_claim, task_ledger_release_claim,
 * task_ledger_record_handoff) without introducing parallel state tables or process-local locks.
 *
 * ATAX prepares durable checkpoints and continuation envelopes; it never spawns or dispatches agents.
 */
import {
  ACCOUNTING_METHOD_CONSERVATIVE,
  MAX_JOURNAL_ENTRIES,
  buildContinuationContext,
  buildDelegationGuidance,
  buildExternalHandoffEnvelope,
  evaluateDelegationPressure,
  normalizeBudgetSnapshot,
  normalizeProgressCheckpoint,
  validateDelegationModality,
} from '../../shared/work-socket-delegation-contract.mjs';
import {
  TOKENIZER_ID,
  canonicalPayload,
  estimateTextTokens,
} from '../socket-budget/index.mjs';

export class WorkSocketDelegationError extends Error {
  constructor(code, message, details = {}) {
    super(message);
    this.name = 'WorkSocketDelegationError';
    this.code = code;
    this.details = details;
  }
}

const requireAdapter = (adapters, name) => {
  if (typeof adapters?.[name] !== 'function') {
    throw new WorkSocketDelegationError('adapter_not_configured', 'Missing canonical adapter: ' + name, { adapter: name });
  }
  return adapters[name];
};

const clampJournalLimit = (value) => {
  const n = Number(value ?? 25);
  if (!Number.isFinite(n) || n < 1) return 25;
  return Math.min(MAX_JOURNAL_ENTRIES, Math.floor(n));
};

function enforceIsolation(socket, { principalId = null, workingBrainId = null } = {}) {
  const socketPrincipal = socket?.principalId ?? socket?.principal_id ?? socket?.ownerId ?? socket?.owner_id ?? null;
  if (socketPrincipal && principalId && String(socketPrincipal) !== String(principalId)) {
    throw new WorkSocketDelegationError(
      'principal_isolation_violation',
      'WorkSocket belongs to a different principal and cannot be accessed or mutated.',
      { socketId: socket?.id ?? null },
    );
  }
  const socketBrain = socket?.workingBrainId ?? socket?.working_brain_id ?? null;
  if (socketBrain && workingBrainId && String(socketBrain) !== String(workingBrainId)) {
    throw new WorkSocketDelegationError(
      'working_brain_isolation_violation',
      'WorkSocket belongs to a different Working Brain and cannot be accessed or mutated across Brain boundaries.',
      { socketId: socket?.id ?? null },
    );
  }
}

function assertModalityAllowed(modality, operation) {
  const check = validateDelegationModality(modality, operation);
  if (!check.allowed) {
    throw new WorkSocketDelegationError(check.code, check.reason, { modality: check.modality, operation });
  }
}

function extractLatestCheckpointFromJournal(journal = [], socket = null) {
  for (let i = journal.length - 1; i >= 0; i -= 1) {
    const entry = journal[i];
    const candidate = entry?.payload?.checkpoint ?? entry?.payload?.heartbeat_context?.checkpoint ?? null;
    if (candidate && typeof candidate === 'object' && candidate.agentId && candidate.summary) {
      try {
        return normalizeProgressCheckpoint({
          ...candidate,
          recordedAt: candidate.recordedAt || entry.created_at || entry.createdAt || null,
        });
      } catch {
        // Ignore malformed legacy heartbeat payloads and continue scanning
      }
    }
  }
  const hb = socket?.heartbeat_context?.checkpoint ?? socket?.heartbeatContext?.checkpoint ?? null;
  if (hb && typeof hb === 'object' && hb.agentId && hb.summary) {
    try {
      return normalizeProgressCheckpoint(hb);
    } catch {
      return null;
    }
  }
  return null;
}

function normalizeJournalEntries(rawJournal, limit) {
  const entries = Array.isArray(rawJournal) ? rawJournal : [];
  const chronological = [...entries].sort((a, b) => {
    const ta = String(a?.created_at ?? a?.createdAt ?? '');
    const tb = String(b?.created_at ?? b?.createdAt ?? '');
    if (ta && tb && ta !== tb) return ta.localeCompare(tb);
    return Number(a?.id ?? 0) - Number(b?.id ?? 0);
  });
  const totalCount = chronological.length;
  const sliced = chronological.slice(-limit);
  return {
    entries: sliced,
    meta: {
      limit,
      returned: sliced.length,
      totalCount,
      truncated: totalCount > sliced.length,
      nextCursor: totalCount > sliced.length ? (sliced[0]?.created_at ?? sliced[0]?.id ?? null) : null,
      appendOnly: true,
    },
  };
}

/**
 * Canonical Supabase / Data-API adapter factory for WorkSocket delegation.
 * Uses existing public.tasks, public.task_events, public.socket_task_budgets,
 * public.socket_usage_events, public.socket_overflow_reports and canonical RPCs.
 */
export function createCanonicalWorkSocketDelegationAdapters({
  db,
  principal = null,
  workingBrainId = null,
} = {}) {
  if (!db || typeof db.rpc !== 'function' || typeof db.request !== 'function') {
    throw new WorkSocketDelegationError(
      'canonical_ledger_unavailable',
      'Canonical Supabase ledger db (rpc + request) is required.',
    );
  }

  const encode = (value) => encodeURIComponent(String(value));

  return Object.freeze({
    async getSocket(socketId) {
      const id = String(socketId || '').trim();
      if (!id) return null;
      let rows = [];
      try {
        rows = await db.request(
          `tasks?id=eq.${encode(id)}&select=id,title,description,status,goal_id,parent_task_id,claimed_by_agent_id,claim_token,claim_expires_at,heartbeat_at,heartbeat_context,acceptance_criteria,metadata,created_at,updated_at&limit=1`,
        );
      } catch {
        rows = [];
      }
      const task = Array.isArray(rows) ? rows[0] : null;
      if (task) {
        let children = [];
        try {
          const childRows = await db.request(
            `tasks?parent_task_id=eq.${encode(id)}&select=id,title,status&order=created_at.asc&limit=32`,
          );
          if (Array.isArray(childRows)) {
            children = childRows.map((c) => ({ id: c.id, level: 'task', title: c.title, status: c.status }));
          }
        } catch {
          children = [];
        }
        let dependencies = [];
        try {
          const depRows = await db.request(
            `task_dependencies?task_id=eq.${encode(id)}&select=depends_on_task_id&limit=32`,
          );
          if (Array.isArray(depRows)) {
            dependencies = depRows.map((d) => d.depends_on_task_id).filter(Boolean);
          }
        } catch {
          dependencies = [];
        }
        const meta = task.metadata && typeof task.metadata === 'object' ? task.metadata : {};
        return {
          id: task.id,
          level: meta.level || 'task',
          title: task.title || task.id,
          description: task.description || null,
          status: task.status || 'queued',
          parent: task.parent_task_id
            ? { id: task.parent_task_id, level: 'task' }
            : task.goal_id
              ? { id: task.goal_id, level: 'goal' }
              : null,
          children,
          dependencies,
          acceptance: Array.isArray(task.acceptance_criteria)
            ? task.acceptance_criteria
            : Array.isArray(meta.acceptance)
              ? meta.acceptance
              : [],
          claimedByAgentId: task.claimed_by_agent_id || null,
          claimExpiresAt: task.claim_expires_at || null,
          heartbeatContext: task.heartbeat_context || {},
          principalId: meta.principal_id ?? meta.owner_id ?? null,
          workingBrainId: meta.working_brain_id ?? null,
          systemKey: meta.system_key ?? null,
          verification: meta.verification ?? { status: 'pending_independent_verification' },
        };
      }

      // Fallback to work_nodes for Vision/Goal sockets
      try {
        const nodeRows = await db.request(
          `work_nodes?id=eq.${encode(id)}&select=id,node_key,level,parent_id,system_key,title,description,status,metadata,claimed_by,claim_expires_at&limit=1`,
        );
        const node = Array.isArray(nodeRows) ? nodeRows[0] : null;
        if (!node) return null;
        let childNodes = [];
        try {
          const cRows = await db.request(
            `work_nodes?parent_id=eq.${encode(id)}&select=id,level,title,status&order=created_at.asc&limit=32`,
          );
          if (Array.isArray(cRows)) childNodes = cRows;
        } catch {
          childNodes = [];
        }
        const meta = node.metadata && typeof node.metadata === 'object' ? node.metadata : {};
        return {
          id: node.id,
          level: node.level,
          title: node.title || node.node_key || node.id,
          description: node.description || null,
          status: node.status || 'ready',
          parent: node.parent_id ? { id: node.parent_id } : null,
          children: childNodes,
          dependencies: Array.isArray(meta.dependencies) ? meta.dependencies : [],
          acceptance: Array.isArray(meta.acceptance) ? meta.acceptance : [],
          claimedByAgentId: node.claimed_by || null,
          claimExpiresAt: node.claim_expires_at || null,
          heartbeatContext: meta.heartbeat_context || {},
          principalId: meta.principal_id ?? meta.owner_id ?? null,
          workingBrainId: meta.working_brain_id ?? null,
          systemKey: node.system_key ?? null,
          verification: meta.verification ?? { status: 'pending_independent_verification' },
        };
      } catch {
        return null;
      }
    },

    async getBudgetSnapshot(socketId) {
      const id = String(socketId || '').trim();
      if (!id) return normalizeBudgetSnapshot({});
      let budgetRow = null;
      let overflowRow = null;
      try {
        const rows = await db.request(
          `socket_task_budgets?task_id=eq.${encode(id)}&select=task_id,version,max_input,max_output,max_total,input_used,output_used,updated_at&limit=1`,
        );
        budgetRow = Array.isArray(rows) ? rows[0] : null;
      } catch {
        budgetRow = null;
      }
      try {
        const overflowRows = await db.request(
          `socket_overflow_reports?task_id=eq.${encode(id)}&select=task_id,reason,usage_snapshot,reported_at&limit=1`,
        );
        overflowRow = Array.isArray(overflowRows) ? overflowRows[0] : null;
      } catch {
        overflowRow = null;
      }
      if (!budgetRow) {
        return normalizeBudgetSnapshot({
          overflowReported: Boolean(overflowRow),
          accountingMethod: TOKENIZER_ID,
        });
      }
      return normalizeBudgetSnapshot({
        max_input: Number(budgetRow.max_input),
        max_output: Number(budgetRow.max_output),
        max_total: Number(budgetRow.max_total),
        input_used: Number(budgetRow.input_used),
        output_used: Number(budgetRow.output_used),
        overflowReported: Boolean(overflowRow),
        accountingMethod: TOKENIZER_ID,
      });
    },

    async getProgressJournal(socketId, { limit = 25, afterTimestamp = null } = {}) {
      const id = String(socketId || '').trim();
      const bounded = clampJournalLimit(limit);
      const afterFilter = afterTimestamp ? `&created_at=gt.${encode(afterTimestamp)}` : '';
      try {
        const rows = await db.request(
          `task_events?task_id=eq.${encode(id)}${afterFilter}&select=id,task_id,event_type,agent_id,message,payload,created_at&order=created_at.desc&limit=${bounded}`,
        );
        return Array.isArray(rows) ? rows.reverse() : [];
      } catch {
        return [];
      }
    },

    async checkClaim({ socketId, agentId, claimToken }) {
      if (!socketId || !agentId || !claimToken) return false;
      try {
        const result = await db.rpc('task_ledger_check_claim', {
          task_id_in: socketId,
          agent_id_in: String(agentId),
          claim_token_in: String(claimToken),
        });
        return result === true;
      } catch {
        return false;
      }
    },

    async appendCheckpoint({ socket, agentId, claimToken, checkpoint, leaseSeconds = 90 }) {
      const recordedAt = checkpoint.recordedAt || new Date().toISOString();
      const checkpointPayload = {
        ...checkpoint,
        recordedAt,
      };
      const heartbeatContext = {
        activity: 'delegation_checkpoint',
        progress: checkpoint.summary,
        next_action: checkpoint.nextAction || 'Continue from persisted checkpoint.',
        checkpoint: checkpointPayload,
        principal_id: principal?.id ?? null,
        working_brain_id: workingBrainId ?? socket?.workingBrainId ?? null,
      };
      const updated = await db.rpc('task_ledger_heartbeat_claim', {
        task_id_in: socket.id,
        agent_id_in: String(agentId),
        claim_token_in: String(claimToken),
        current_step_in: checkpoint.summary.slice(0, 500),
        lease_seconds_in: Math.max(30, Math.min(90, Number(leaseSeconds) || 90)),
        heartbeat_context_in: heartbeatContext,
      });
      if (!updated || !updated.id) {
        return { persisted: false };
      }
      return {
        persisted: true,
        taskId: updated.id,
        heartbeatAt: updated.heartbeat_at || recordedAt,
        eventType: 'heartbeat',
        viaRpc: 'task_ledger_heartbeat_claim',
      };
    },

    async releaseClaim({ socketId, agentId, claimToken, releaseStatus = 'queued', reason = null }) {
      const released = await db.rpc('task_ledger_release_claim', {
        task_id_in: socketId,
        agent_id_in: String(agentId),
        claim_token_in: String(claimToken),
        release_status_in: releaseStatus || 'queued',
        reason_in: reason || 'Voluntary checkpoint handoff for external transient continuation.',
      });
      if (!released || !released.id || released.claim_token !== null || released.claimed_by_agent_id !== null) {
        return { released: false };
      }
      return {
        released: true,
        taskId: released.id,
        status: released.status,
        viaRpc: 'task_ledger_release_claim',
      };
    },

    async recordFormerLeaseHandoff({ socketId, previousAgentId, previousClaimToken, handoffNote, context = {} }) {
      const event = await db.rpc('task_ledger_record_handoff', {
        task_id_in: socketId,
        previous_agent_id_in: String(previousAgentId),
        previous_claim_token_in: String(previousClaimToken),
        handoff_note_in: String(handoffNote),
        context_in: context && typeof context === 'object' ? context : {},
      });
      if (!event || !event.id) {
        return { recorded: false };
      }
      return {
        recorded: true,
        eventId: event.id,
        eventType: event.event_type || 'handoff',
        viaRpc: 'task_ledger_record_handoff',
      };
    },
  });
}

/**
 * Required adapters:
 * getSocket, getBudgetSnapshot, getProgressJournal, checkClaim,
 * appendCheckpoint, releaseClaim, and optional recordFormerLeaseHandoff.
 * appendCheckpoint must use the canonical fenced heartbeat/checkpoint path.
 * releaseClaim must use the canonical fenced release path.
 * recordFormerLeaseHandoff must ONLY be used when a claim has been lost/expired.
 */
export function createWorkSocketDelegationService(adapters = {}) {
  const getSocket = requireAdapter(adapters, 'getSocket');
  const getBudgetSnapshot = requireAdapter(adapters, 'getBudgetSnapshot');
  const getProgressJournal = requireAdapter(adapters, 'getProgressJournal');

  return Object.freeze({
    async inspect(socketId, {
      principalId = null,
      workingBrainId = null,
      journalLimit = 25,
      modality = null,
      providerUsage = null,
    } = {}) {
      const socket = await getSocket(socketId);
      if (!socket?.id || !socket?.level) {
        throw new WorkSocketDelegationError('socket_not_found', 'WorkSocket was not found.', { socketId });
      }
      enforceIsolation(socket, { principalId, workingBrainId });
      const limit = clampJournalLimit(journalLimit);
      const [rawBudget, rawJournal] = await Promise.all([
        getBudgetSnapshot(socket.id),
        getProgressJournal(socket.id, { limit }),
      ]);
      const budget = normalizeBudgetSnapshot({
        ...(rawBudget && typeof rawBudget === 'object' ? rawBudget : {}),
        ...(providerUsage ? { providerUsage } : {}),
      });
      const { entries: journal, meta: journalMeta } = normalizeJournalEntries(rawJournal, limit);
      const latestCheckpoint = extractLatestCheckpointFromJournal(journal, socket);
      return {
        socket,
        latestCheckpoint,
        guidance: buildDelegationGuidance({
          level: socket.level,
          title: socket.title || socket.id,
          socketId: socket.id,
          budget,
          modality,
          hasUnfinishedWork: !['completed', 'verified'].includes(String(socket.status || '').toLowerCase()),
        }),
        budget,
        journal,
        journalMeta,
      };
    },

    async evaluateBudget({
      socketId,
      direction = 'input',
      payload = '',
      kind = 'text',
      providerUsage = null,
      principalId = null,
      workingBrainId = null,
      messageOverheadTokens = 8,
    } = {}) {
      if (direction !== 'input' && direction !== 'output') {
        throw new WorkSocketDelegationError('invalid_budget_direction', 'direction must be input or output.');
      }
      const socket = await getSocket(socketId);
      if (!socket?.id || !socket?.level) {
        throw new WorkSocketDelegationError('socket_not_found', 'WorkSocket was not found.', { socketId });
      }
      enforceIsolation(socket, { principalId, workingBrainId });
      const rawBudget = await getBudgetSnapshot(socket.id);
      const currentBudget = normalizeBudgetSnapshot({
        ...(rawBudget && typeof rawBudget === 'object' ? rawBudget : {}),
        ...(providerUsage ? { providerUsage } : {}),
      });

      const payloadBytes = kind === 'tool'
        ? estimateTextTokens(canonicalPayload(payload))
        : estimateTextTokens(String(payload ?? ''));
      const estimatedTokens = payloadBytes + Math.max(0, Number(messageOverheadTokens) || 0);

      if (!currentBudget.configured) {
        const decision = evaluateDelegationPressure({
          level: socket.level,
          budget: currentBudget,
          hasUnfinishedWork: true,
        });
        return {
          socketId: socket.id,
          admitted: currentBudget.admitAdditionalContext,
          estimatedTokens,
          accountingMethod: ACCOUNTING_METHOD_CONSERVATIVE,
          isExactProviderTokenization: false,
          budget: currentBudget,
          decision,
        };
      }

      const projectedInput = currentBudget.inputUsedTokens + (direction === 'input' ? estimatedTokens : 0);
      const projectedOutput = currentBudget.outputUsedTokens + (direction === 'output' ? estimatedTokens : 0);
      const projectedBudget = normalizeBudgetSnapshot({
        maxInputTokens: currentBudget.maxInputTokens,
        maxOutputTokens: currentBudget.maxOutputTokens,
        maxTotalTokens: currentBudget.maxTotalTokens,
        inputUsedTokens: projectedInput,
        outputUsedTokens: projectedOutput,
        overflowReported: currentBudget.overflowReported,
        providerUsage: currentBudget.providerUsage,
        accountingMethod: TOKENIZER_ID,
      });

      const decision = evaluateDelegationPressure({
        level: socket.level,
        budget: projectedBudget,
        hasUnfinishedWork: !['completed', 'verified'].includes(String(socket.status || '').toLowerCase()),
      });

      const admitted = currentBudget.status !== 'exceeded' && projectedBudget.status !== 'exceeded';
      return {
        socketId: socket.id,
        direction,
        admitted,
        estimatedTokens,
        accountingMethod: TOKENIZER_ID,
        isExactProviderTokenization: false,
        currentBudget,
        projectedBudget,
        decision,
      };
    },

    async checkpoint({
      socketId,
      agentId,
      sessionId = null,
      claimToken,
      checkpoint,
      leaseSeconds = 90,
      modality = null,
      principalId = null,
      workingBrainId = null,
      providerUsage = null,
    } = {}) {
      assertModalityAllowed(modality, 'checkpoint');
      const checkClaim = requireAdapter(adapters, 'checkClaim');
      const appendCheckpoint = requireAdapter(adapters, 'appendCheckpoint');
      const socket = await getSocket(socketId);
      if (!socket?.id || !socket?.level) {
        throw new WorkSocketDelegationError('socket_not_found', 'WorkSocket was not found.', { socketId });
      }
      enforceIsolation(socket, { principalId, workingBrainId });

      const authoritativeRaw = await getBudgetSnapshot(socket.id);
      const authoritativeBudget = normalizeBudgetSnapshot({
        ...(authoritativeRaw && typeof authoritativeRaw === 'object' ? authoritativeRaw : {}),
        ...(providerUsage ? { providerUsage } : {}),
      });

      const normalized = normalizeProgressCheckpoint({
        ...checkpoint,
        sessionId: checkpoint?.sessionId ?? sessionId,
        recordedAt: checkpoint?.recordedAt ?? checkpoint?.timestamp ?? new Date().toISOString(),
        budget: authoritativeBudget,
      });

      if (normalized.agentId !== String(agentId || '')) {
        throw new WorkSocketDelegationError('agent_identity_mismatch', 'Checkpoint agent identity does not match the active claimant.');
      }

      const ownsClaim = await checkClaim({ socketId: socket.id, agentId, claimToken });
      if (!ownsClaim) {
        throw new WorkSocketDelegationError(
          'claim_not_owned',
          'The active WorkSocket claim is missing, expired, or fenced out. Stop writes and use the former-lease handoff path.',
          { formerLeaseHandoffRecommended: true },
        );
      }

      const persisted = await appendCheckpoint({ socket, agentId, claimToken, checkpoint: normalized, leaseSeconds });
      if (!persisted || persisted.persisted !== true) {
        throw new WorkSocketDelegationError('checkpoint_not_persisted', 'Checkpoint persistence was not confirmed.');
      }

      const guidance = buildDelegationGuidance({
        level: socket.level,
        title: socket.title || socket.id,
        socketId: socket.id,
        budget: authoritativeBudget,
        modality,
        hasUnfinishedWork: normalized.status !== 'completed',
      });

      return {
        status: 'checkpoint_persisted',
        persistedCheckpoint: persisted,
        checkpoint: normalized,
        budget: authoritativeBudget,
        guidance,
        claimReleased: false,
      };
    },

    async checkpointAndPrepareHandoff({
      socketId,
      agentId,
      sessionId = null,
      claimToken,
      checkpoint,
      acceptance = null,
      dependencies = null,
      verification = null,
      releaseStatus = 'queued',
      reason = null,
      modality = null,
      principalId = null,
      workingBrainId = null,
      journalLimit = 50,
      providerUsage = null,
    } = {}) {
      assertModalityAllowed(modality, 'handoff');
      const checkClaim = requireAdapter(adapters, 'checkClaim');
      const appendCheckpoint = requireAdapter(adapters, 'appendCheckpoint');
      const releaseClaim = requireAdapter(adapters, 'releaseClaim');
      const socket = await getSocket(socketId);
      if (!socket?.id || !socket?.level) {
        throw new WorkSocketDelegationError('socket_not_found', 'WorkSocket was not found.', { socketId });
      }
      enforceIsolation(socket, { principalId, workingBrainId });

      // Authoritative server-side budget snapshot is always fetched from durable storage;
      // caller-supplied budget snapshots are never trusted as authorization credentials.
      const authoritativeRaw = await getBudgetSnapshot(socket.id);
      const authoritativeBudget = normalizeBudgetSnapshot({
        ...(authoritativeRaw && typeof authoritativeRaw === 'object' ? authoritativeRaw : {}),
        ...(providerUsage ? { providerUsage } : {}),
      });

      const normalized = normalizeProgressCheckpoint({
        ...checkpoint,
        sessionId: checkpoint?.sessionId ?? sessionId,
        handoffReason: checkpoint?.handoffReason ?? reason ?? 'voluntary_checkpoint_handoff',
        recordedAt: checkpoint?.recordedAt ?? checkpoint?.timestamp ?? new Date().toISOString(),
        budget: authoritativeBudget,
      });

      if (normalized.agentId !== String(agentId || '')) {
        throw new WorkSocketDelegationError('agent_identity_mismatch', 'Checkpoint agent identity does not match the active claimant.');
      }

      const ownsClaim = await checkClaim({ socketId: socket.id, agentId, claimToken });
      if (!ownsClaim) {
        throw new WorkSocketDelegationError(
          'claim_not_owned',
          'The active WorkSocket claim is missing, expired or fenced out. Do not mutate this socket.',
          { formerLeaseHandoffRecommended: true },
        );
      }

      const persisted = await appendCheckpoint({ socket, agentId, claimToken, checkpoint: normalized });
      if (!persisted || persisted.persisted !== true) {
        throw new WorkSocketDelegationError(
          'checkpoint_not_persisted',
          'Checkpoint persistence was not confirmed; claim remains untouched.',
          { claimReleased: false, readyForReassignment: false },
        );
      }

      const released = await releaseClaim({
        socketId: socket.id,
        agentId,
        claimToken,
        releaseStatus,
        reason: normalized.handoffReason || reason,
      });
      if (!released || released.released !== true) {
        throw new WorkSocketDelegationError(
          'claim_release_unconfirmed',
          'Checkpoint was persisted, but claim release was not confirmed. Do not dispatch continuation yet.',
          { checkpointPersisted: true, readyForReassignment: false },
        );
      }

      const limit = clampJournalLimit(journalLimit);
      const [rawJournal, latestBudgetRaw] = await Promise.all([
        getProgressJournal(socket.id, { limit }),
        getBudgetSnapshot(socket.id),
      ]);
      const latestBudget = normalizeBudgetSnapshot({
        ...(latestBudgetRaw && typeof latestBudgetRaw === 'object' ? latestBudgetRaw : {}),
        ...(providerUsage ? { providerUsage } : {}),
      });
      const { entries: journal, meta: journalMeta } = normalizeJournalEntries(rawJournal, limit);

      const effectiveAcceptance = Array.isArray(acceptance) ? acceptance : (Array.isArray(socket.acceptance) ? socket.acceptance : []);
      const effectiveDependencies = Array.isArray(dependencies) ? dependencies : (Array.isArray(socket.dependencies) ? socket.dependencies : []);
      const effectiveVerification = verification || socket.verification || {};

      const envelope = buildExternalHandoffEnvelope({
        socketId: socket.id,
        level: socket.level,
        socket,
        parentSocket: socket.parent ?? null,
        childSockets: socket.children ?? [],
        checkpoint: normalized,
        journal,
        journalMeta,
        acceptance: effectiveAcceptance,
        dependencies: effectiveDependencies,
        budget: latestBudget,
        verification: effectiveVerification,
        isolation: {
          principalId: principalId ?? socket.principalId ?? null,
          workingBrainId: workingBrainId ?? socket.workingBrainId ?? null,
        },
      });

      return {
        status: 'handoff_prepared',
        readyForReassignment: true,
        persistedCheckpoint: persisted,
        releasedClaim: released,
        envelope,
        dispatchPerformed: false,
        budget: latestBudget,
      };
    },

    async recordLostLeaseHandoff({
      socketId,
      previousAgentId,
      previousClaimToken,
      handoffNote,
      checkpoint = null,
      context = {},
      principalId = null,
      workingBrainId = null,
    } = {}) {
      const checkClaim = requireAdapter(adapters, 'checkClaim');
      const recordFormerLeaseHandoff = requireAdapter(adapters, 'recordFormerLeaseHandoff');
      const socket = await getSocket(socketId);
      if (!socket?.id || !socket?.level) {
        throw new WorkSocketDelegationError('socket_not_found', 'WorkSocket was not found.', { socketId });
      }
      enforceIsolation(socket, { principalId, workingBrainId });

      const stillOwnsClaim = await checkClaim({
        socketId: socket.id,
        agentId: previousAgentId,
        claimToken: previousClaimToken,
      });
      if (stillOwnsClaim) {
        throw new WorkSocketDelegationError(
          'active_claim_use_fenced_checkpoint',
          'Claim is still active. Do not misuse task_ledger_record_handoff while holding an active lease; use fenced checkpoint and release instead.',
        );
      }

      const normalizedCheckpoint = checkpoint
        ? normalizeProgressCheckpoint({ ...checkpoint, agentId: checkpoint.agentId || previousAgentId })
        : null;
      const recorded = await recordFormerLeaseHandoff({
        socketId: socket.id,
        previousAgentId,
        previousClaimToken,
        handoffNote: String(handoffNote || normalizedCheckpoint?.summary || 'Former lease holder recorded partial handoff note.'),
        context: {
          ...(context && typeof context === 'object' ? context : {}),
          ...(normalizedCheckpoint ? { checkpoint: normalizedCheckpoint } : {}),
          formerLeaseOnly: true,
        },
      });

      if (!recorded || recorded.recorded !== true) {
        throw new WorkSocketDelegationError('former_lease_handoff_not_recorded', 'Former-lease handoff event was not confirmed.');
      }

      return {
        status: 'former_lease_handoff_recorded',
        recorded,
        mutatedTaskState: false,
        dispatchPerformed: false,
      };
    },

    async getContinuationContext(socketId, {
      principalId = null,
      workingBrainId = null,
      journalLimit = 25,
      afterTimestamp = null,
      providerUsage = null,
    } = {}) {
      const socket = await getSocket(socketId);
      if (!socket?.id || !socket?.level) {
        throw new WorkSocketDelegationError('socket_not_found', 'WorkSocket was not found.', { socketId });
      }
      enforceIsolation(socket, { principalId, workingBrainId });
      const limit = clampJournalLimit(journalLimit);
      const [rawBudget, rawJournal] = await Promise.all([
        getBudgetSnapshot(socket.id),
        getProgressJournal(socket.id, { limit, afterTimestamp }),
      ]);
      const budget = normalizeBudgetSnapshot({
        ...(rawBudget && typeof rawBudget === 'object' ? rawBudget : {}),
        ...(providerUsage ? { providerUsage } : {}),
      });
      const { entries: journal, meta: journalMeta } = normalizeJournalEntries(rawJournal, limit);
      const latestCheckpoint = extractLatestCheckpointFromJournal(journal, socket);

      const continuation = buildContinuationContext({
        socket,
        parentSocket: socket.parent ?? null,
        childSockets: socket.children ?? [],
        latestCheckpoint,
        journal,
        journalMeta,
        acceptance: Array.isArray(socket.acceptance) ? socket.acceptance : [],
        dependencies: Array.isArray(socket.dependencies) ? socket.dependencies : [],
        budget,
        verification: socket.verification || {},
        isolation: {
          principalId: principalId ?? socket.principalId ?? null,
          workingBrainId: workingBrainId ?? socket.workingBrainId ?? null,
        },
      });

      return {
        ...continuation,
        guidance: buildDelegationGuidance({
          level: socket.level,
          title: socket.title || socket.id,
          socketId: socket.id,
          budget,
          hasUnfinishedWork: !['completed', 'verified'].includes(String(socket.status || '').toLowerCase()),
        }),
      };
    },
  });
}
