import { wrapHandlerWithWorkflowBridge } from './test-session-bootstrap.mjs';
import { ATAX_MODULES } from '../../shared/atax-module-registry.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { PUBLIC_MCP_TOOL_NAMES } from '../../shared/techne-workflow-contract.mjs';
import { createHash } from 'node:crypto';
import {
  AgentWorkContinuityError,
  buildBoundedJournalSummary,
  buildContinuityHandoffEnvelope,
  buildDelegationGuidance,
  buildGeneralHierarchyGuidance,
  createRunBudgetTracker,
  formatDelegationGuidancePrompt,
  normalizeContextBudget,
  normalizeJournalEntry,
  scrubSensitiveText,
} from '../../shared/agent-work-continuity-contract.mjs';
import {
  createAgentWorkContinuityService,
  createSupabaseContinuityAdapters,
} from './agent-work-continuity-service.mjs';
import { createAgentWorkContinuityTools } from './agent-work-continuity-tools.mjs';
import { CANONICAL_RPC_ALLOWLIST } from './data-api-ledger.mjs';
import { createHandler as _rawCreateHandler } from './worker.mjs';
const createHandler = (...args) => wrapHandlerWithWorkflowBridge(_rawCreateHandler(...args));
import { ensureTestWorkingBrainSession, createSessionBindingRpcHandler } from './test-session-bootstrap.mjs';
let buildPromptForResolvedCandidate = null;
try {
  ({ buildPromptForResolvedCandidate } = await import('../../server/ataxInferenceTrickle.ts'));
} catch {
  // Plain node --test without tsx loader; covered by npm test (node --import tsx --test).
}

/**
 * In-memory simulator of the canonical Supabase RPC semantics
 * (append-only journal table, principal isolation, keyset pagination,
 * parent/child budget capping, usage_event_id deduplication, and atomic claims)
 * used to verify end-to-end service & MCP wiring without touching production DB.
 */
function createSimulatedContinuityDb() {
  const journalRows = [];
  const budgetRows = new Map();
  const activeClaims = new Map();
  let seq = 0;

  const nextUuid = () => {
    seq += 1;
    const tail = String(seq).padStart(12, '0');
    return `00000000-0000-4000-8000-${tail}`;
  };

  return {
    journalRows,
    budgetRows,
    activeClaims,
    async rpc(name, params = {}) {
      if (!CANONICAL_RPC_ALLOWLIST.has(name)) {
        throw new Error(`RPC not allowlisted: ${name}`);
      }

      if (name === 'atax_work_socket_agent_journal_append_v1') {
        const e = params.entry_in;
        if (!e || typeof e !== 'object') throw new Error('entry_in must be a JSON object');
        if (!e.principal_id) throw new Error('principal_id is required');
        if (e.supersedes_entry_id) {
          const target = journalRows.find(
            (r) =>
              r.entry_id === e.supersedes_entry_id &&
              r.principal_id === e.principal_id &&
              r.work_socket_type === e.socket_type &&
              r.work_socket_id === e.socket_id,
          );
          if (!target) throw new Error('supersedes_entry_id not found within principal and WorkSocket scope');
        }
        if (e.idempotency_key) {
          const existing = journalRows.find(
            (r) =>
              r.principal_id === e.principal_id &&
              r.work_socket_type === e.socket_type &&
              r.work_socket_id === e.socket_id &&
              r.idempotency_key === e.idempotency_key,
          );
          if (existing) return { ...existing, idempotent_replay: true };
        }
        const row = {
          entry_id: nextUuid(),
          principal_id: e.principal_id,
          work_socket_type: e.socket_type,
          work_socket_id: e.socket_id,
          agent_id: e.agent_id,
          agent_run_id: e.agent_run_id,
          handoff_id: e.handoff_id ?? null,
          supersedes_entry_id: e.supersedes_entry_id ?? null,
          idempotency_key: e.idempotency_key ?? null,
          event_type: e.event_type || 'progress',
          status: e.status || 'in_progress',
          summary: e.summary,
          completed: Array.isArray(e.completed) ? [...e.completed] : [],
          remaining: Array.isArray(e.remaining) ? [...e.remaining] : [],
          findings: Array.isArray(e.findings) ? [...e.findings] : [],
          blockers: Array.isArray(e.blockers) ? [...e.blockers] : [],
          next_action: e.next_action ?? null,
          usage: e.usage && typeof e.usage === 'object' ? { ...e.usage } : {},
          metadata: e.metadata && typeof e.metadata === 'object' ? { ...e.metadata } : {},
          created_at: e.metadata?.__test_created_at || new Date(Date.UTC(2026, 11, 13, 12, 0, seq)).toISOString(),
          idempotent_replay: false,
        };
        journalRows.push(Object.freeze(row));
        return row;
      }

      if (name === 'atax_work_socket_agent_journal_list_v1') {
        const {
          principal_id_in,
          socket_type_in,
          socket_id_in,
          before_created_at_in = null,
          before_entry_id_in = null,
          limit_in = 30,
        } = params;
        const filtered = journalRows
          .filter(
            (r) =>
              r.principal_id === principal_id_in &&
              r.work_socket_type === socket_type_in &&
              r.work_socket_id === socket_id_in,
          )
          .filter((r) => {
            if (!before_created_at_in) return true;
            if (r.created_at < before_created_at_in) return true;
            if (r.created_at === before_created_at_in && before_entry_id_in) {
              return r.entry_id < before_entry_id_in;
            }
            return false;
          })
          .sort((a, b) => {
            if (a.created_at !== b.created_at) return b.created_at.localeCompare(a.created_at);
            return b.entry_id.localeCompare(a.entry_id);
          });
        return filtered.slice(0, Math.max(1, Math.min(101, Number(limit_in) || 30)));
      }

      if (name === 'atax_work_socket_agent_budget_checkpoint_v1') {
        const b = params.budget_in;
        if (!b || !b.principal_id) throw new Error('principal_id is required');
        let effectiveMax = Number(b.max_tokens);
        let parentBudgetId = null;
        let parentCapped = false;
        if (b.parent_socket_type && b.parent_socket_id && b.parent_agent_run_id) {
          const pKey = `${b.principal_id}:${b.parent_socket_type}:${b.parent_socket_id}:${b.parent_agent_run_id}`;
          const parent = budgetRows.get(pKey);
          if (!parent) throw new Error('Parent budget not found within principal scope');
          parentBudgetId = parent.budget_id;
          const parentRemaining = Math.max(0, parent.max_tokens - parent.consumed_tokens - parent.reserved_tokens);
          if (parentRemaining <= 0) throw new Error('Parent context budget is exhausted; cannot allocate child budget');
          if (effectiveMax > parentRemaining) {
            effectiveMax = parentRemaining;
            parentCapped = true;
          }
        }
        const key = `${b.principal_id}:${b.socket_type}:${b.socket_id}:${b.agent_run_id}`;
        const existing = budgetRows.get(key);
        const appliedEvents = new Set(existing?.metadata?.applied_usage_events || []);
        const usageEventId = b.usage_event_id || null;
        let duplicateUsageEvent = false;
        let finalConsumed = Number(b.consumed_tokens || 0);
        const delta = Number(b.delta_tokens || 0);
        if (existing) {
          if (usageEventId && appliedEvents.has(usageEventId)) {
            duplicateUsageEvent = true;
            finalConsumed = existing.consumed_tokens;
          } else if (delta > 0) {
            finalConsumed = Math.max(existing.consumed_tokens + delta, finalConsumed);
            if (usageEventId) appliedEvents.add(usageEventId);
          } else {
            finalConsumed = Math.max(existing.consumed_tokens, finalConsumed);
            if (usageEventId) appliedEvents.add(usageEventId);
          }
        } else {
          finalConsumed = Math.max(finalConsumed, delta);
          if (usageEventId) appliedEvents.add(usageEventId);
        }
        const reserved = Math.max(0, Number(b.reserved_tokens || 0));
        const warningRatio = Number(b.warning_ratio ?? 0.2);
        const remaining = Math.max(0, effectiveMax - finalConsumed - reserved);
        const ratio = Number((remaining / effectiveMax).toFixed(6));
        const state =
          b.state === 'closed'
            ? 'closed'
            : remaining === 0
              ? 'exhausted'
              : ratio <= warningRatio
                ? 'handoff_recommended'
                : 'within_budget';
        const row = {
          budget_id: existing?.budget_id || nextUuid(),
          principal_id: b.principal_id,
          work_socket_type: b.socket_type,
          work_socket_id: b.socket_id,
          agent_id: b.agent_id,
          agent_run_id: b.agent_run_id,
          parent_budget_id: parentBudgetId || existing?.parent_budget_id || null,
          parent_capped: parentCapped,
          max_tokens: effectiveMax,
          consumed_tokens: finalConsumed,
          reserved_tokens: reserved,
          remaining_tokens: remaining,
          remaining_ratio: ratio,
          warning_ratio: warningRatio,
          state,
          handoff_required: state === 'exhausted',
          handoff_recommended: state === 'exhausted' || state === 'handoff_recommended',
          can_initiate_execution: state !== 'exhausted' && state !== 'closed',
          accounting_mode: b.accounting_mode || 'provider_reported',
          is_estimate: (b.accounting_mode || 'provider_reported') !== 'provider_reported',
          duplicate_usage_event: duplicateUsageEvent,
          metadata: { ...(existing?.metadata || {}), ...(b.metadata || {}), applied_usage_events: [...appliedEvents] },
          updated_at: new Date().toISOString(),
        };
        budgetRows.set(key, row);
        return row;
      }

      if (name === 'atax_work_socket_agent_budget_get_v1') {
        const { principal_id_in, socket_type_in, socket_id_in, agent_run_id_in = null } = params;
        if (agent_run_id_in) {
          return budgetRows.get(`${principal_id_in}:${socket_type_in}:${socket_id_in}:${agent_run_id_in}`) || null;
        }
        const matches = [...budgetRows.values()].filter(
          (r) =>
            r.principal_id === principal_id_in &&
            r.work_socket_type === socket_type_in &&
            r.work_socket_id === socket_id_in,
        );
        return matches.length ? matches[matches.length - 1] : null;
      }

      if (name === 'atax_work_node_claim_socket_v1') {
        const key = `${params.level_in || 'task'}:${params.socket_id_in || 'default'}`;
        const now = Date.now();
        const existing = activeClaims.get(key);
        if (existing && existing.expiresAt > now) {
          return { claimed: false, reason: 'already_claimed', claimed_by: existing.actorId };
        }
        const token = nextUuid();
        const claim = {
          claimed: true,
          claimToken: token,
          actorId: params.actor_id_in,
          expiresAt: now + (Number(params.lease_seconds_in) || 60) * 1000,
        };
        activeClaims.set(key, claim);
        return claim;
      }

      if (name === 'task_ledger_release_claim') {
        const key = `${params.level_in || 'task'}:${params.socket_id_in || 'default'}`;
        const existing = activeClaims.get(key);
        if (!existing || existing.claimToken !== params.claim_token_in) {
          return { released: false, reason: 'fencing_token_mismatch' };
        }
        activeClaims.delete(key);
        return { released: true };
      }

      throw new Error(`Unhandled RPC in simulator: ${name}`);
    },
  };
}

// --- 1. Core Hierarchy & Delegation Guidance ---

test('Vision and Goal guidance delegates only to the next canonical level', () => {
  assert.equal(buildDelegationGuidance({ socketType: 'vision' }).delegation.child_socket_type, 'goal');
  assert.equal(buildDelegationGuidance({ socketType: 'goal' }).delegation.child_socket_type, 'task');
  assert.equal(buildDelegationGuidance({ socketType: 'task' }).delegation.child_socket_type, null);
  assert.equal(buildDelegationGuidance({ socketType: 'task' }).budget.handoff_recommended, false);
  assert.equal(buildDelegationGuidance({ socketType: 'vision' }).delegation.selective_parallel, true);
  assert.match(buildDelegationGuidance({ socketType: 'task' }).delegation.instruction, /sibling Task/i);
});

test('ATAX returns external handoff guidance and never claims to spawn agents', () => {
  const result = buildDelegationGuidance({ socketType: 'goal' });
  assert.equal(result.delegation.external_agent_host_required, true);
  assert.equal(result.delegation.atax_spawns_agents, false);
  const general = buildGeneralHierarchyGuidance();
  assert.equal(general.delegation.atax_spawns_agents, false);
  assert.equal(general.delegation.external_agent_host_required, true);
  assert.equal(general.continuity.independent_verification_required, true);
});

test('universal delegation guidance reaches transient inference execution paths identically', () => {
  const candidate = {
    socket_type: 'goal',
    socket_id: 'goal-auth',
    title: 'Implement OAuth flow',
    domain_tags: ['auth'],
    required_capabilities: ['ts'],
    acceptance_criteria: ['All unit tests pass'],
    work_classification: { work_type: 'goal_decomposition' },
  };
  if (!buildPromptForResolvedCandidate) return;
  const prompt = buildPromptForResolvedCandidate(candidate, undefined, {
    latest_summary: 'Completed PKCE contract',
    completed_work: ['PKCE helper'],
    remaining_work: ['Token refresh task'],
    blockers: [],
    recommended_next_action: 'Create sibling token refresh task',
  });
  assert.match(prompt, /ATAX HIERARCHICAL DELEGATION & CONTINUITY — GOAL/);
  assert.match(prompt, /ATAX quota-aware handoff\/periodic agents/i);
  assert.match(prompt, /Completed \(do not repeat\): PKCE helper/);
  assert.match(prompt, /Remaining: Token refresh task/);
  const expectedGuidance = formatDelegationGuidancePrompt(buildDelegationGuidance({ socketType: 'goal', socketId: 'goal-auth' }));
  assert.ok(prompt.includes(expectedGuidance));
});

// --- 2. Journal Normalization, Immutability, Secret Scrubbing & Principal Isolation ---

test('journal records agent-run identity, completed/remaining work, and scrubs secrets', () => {
  const syntheticBearer = ['secret', 'token', '123456789012345'].join('_');
  const syntheticGh = ['ghp', 'abcdefghijklmnopqrstuvwxyz1234'].join('_');
  const syntheticSk = ['sk', '1234567890123456789012345'].join('-');
  const syntheticSb = ['sb', 'secret', '0'.repeat(19)].join('_');
  const entry = normalizeJournalEntry({
    socket_type: 'task',
    socket_id: 'task-1',
    agent_id: 'agent-a',
    agent_run_id: 'run-a',
    status: 'partially_completed',
    summary: `Implemented API boundary with Bearer ${syntheticBearer} and ${syntheticGh}.`,
    completed: ['Request validation'],
    remaining: ['Wire durable adapter'],
    findings: ['Atomic claim remains authoritative'],
    usage: { input_tokens: 120, output_tokens: 40 },
    metadata: { api_key: syntheticSk, safe: 'ok' },
  });
  assert.equal(entry.agent_run_id, 'run-a');
  assert.deepEqual(entry.remaining, ['Wire durable adapter']);
  assert.equal(entry.usage.total_tokens, 160);
  assert.equal(entry.summary.includes(syntheticBearer), false);
  assert.equal(entry.summary.includes(syntheticGh), false);
  assert.equal(entry.metadata.api_key, '[REDACTED]');
  assert.equal(entry.metadata.safe, 'ok');
  assert.equal(scrubSensitiveText(syntheticSb), '[REDACTED]');
});

test('journal immutability: append-only entries, correction events via supersedes_entry_id, and idempotent replay', async () => {
  const db = createSimulatedContinuityDb();
  const service = createAgentWorkContinuityService(createSupabaseContinuityAdapters());
  const principal = { id: 'principal-alpha' };

  const first = await service.appendJournalEntry(
    {
      socket_type: 'task',
      socket_id: 'task-immut',
      agent_id: 'agent-1',
      agent_run_id: 'run-1',
      idempotency_key: 'step-1',
      summary: 'Initial progress note with minor typo.',
      completed: ['Step A'],
      remaining: ['Step B'],
    },
    { principal, db },
  );
  assert.equal(first.append_only, true);
  assert.equal(first.entry.idempotent_replay, false);

  // Idempotent retry returns the exact same entry without duplicating.
  const replay = await service.appendJournalEntry(
    {
      socket_type: 'task',
      socket_id: 'task-immut',
      agent_id: 'agent-1',
      agent_run_id: 'run-1',
      idempotency_key: 'step-1',
      summary: 'Initial progress note with minor typo.',
      completed: ['Step A'],
      remaining: ['Step B'],
    },
    { principal, db },
  );
  assert.equal(replay.entry.entry_id, first.entry.entry_id);
  assert.equal(replay.entry.idempotent_replay, true);
  assert.equal(db.journalRows.length, 1);

  // Correction is a new appended event referencing supersedes_entry_id; original row is untouched.
  const correction = await service.appendJournalEntry(
    {
      socket_type: 'task',
      socket_id: 'task-immut',
      agent_id: 'agent-1',
      agent_run_id: 'run-1',
      supersedes_entry_id: first.entry.entry_id,
      summary: 'Correction: Step A verified and Step B started.',
      completed: ['Step A (verified)'],
      remaining: ['Step B'],
    },
    { principal, db },
  );
  assert.equal(db.journalRows.length, 2);
  assert.equal(correction.entry.supersedes_entry_id, first.entry.entry_id);
  assert.equal(db.journalRows[0].summary, 'Initial progress note with minor typo.');
  assert.throws(() => {
    db.journalRows[0].summary = 'mutated';
  }, TypeError);
});

test('principal isolation: cross-principal journal reads, corrections, and budgets are strictly isolated', async () => {
  const db = createSimulatedContinuityDb();
  const service = createAgentWorkContinuityService(createSupabaseContinuityAdapters());
  const principalA = { id: 'principal-A' };
  const principalB = { id: 'principal-B' };

  const appended = await service.appendJournalEntry(
    {
      socket_type: 'goal',
      socket_id: 'goal-shared-id',
      agent_id: 'agent-a',
      agent_run_id: 'run-a',
      summary: 'Confidential progress for principal A',
    },
    { principal: principalA, db },
  );
  await service.checkpointBudget(
    {
      socket_type: 'goal',
      socket_id: 'goal-shared-id',
      agent_id: 'agent-a',
      agent_run_id: 'run-a',
      max_tokens: 10000,
      consumed_tokens: 2000,
    },
    { principal: principalA, db },
  );

  // Principal B sees zero entries and null budget for the same socket_id.
  const journalB = await service.getJournal(
    { socket_type: 'goal', socket_id: 'goal-shared-id' },
    { principal: principalB, db },
  );
  assert.equal(journalB.entries.length, 0);
  const budgetB = await service.getBudget(
    { socket_type: 'goal', socket_id: 'goal-shared-id', agent_run_id: 'run-a' },
    { principal: principalB, db },
  );
  assert.equal(budgetB, null);

  // Principal B cannot supersede Principal A's entry or bind to Principal A's parent budget.
  await assert.rejects(
    service.appendJournalEntry(
      {
        socket_type: 'goal',
        socket_id: 'goal-shared-id',
        agent_id: 'agent-b',
        agent_run_id: 'run-b',
        supersedes_entry_id: appended.entry.entry_id,
        summary: 'Cross-principal overwrite attempt',
      },
      { principal: principalB, db },
    ),
    /not found within principal/,
  );
  await assert.rejects(
    service.checkpointBudget(
      {
        socket_type: 'task',
        socket_id: 'task-child',
        agent_id: 'agent-b',
        agent_run_id: 'run-b',
        max_tokens: 2000,
        parent_socket_type: 'goal',
        parent_socket_id: 'goal-shared-id',
        parent_agent_run_id: 'run-a',
      },
      { principal: principalB, db },
    ),
    /Parent budget not found within principal scope/,
  );
});

// --- 3. Sequential Agent Handoff, Continuation & Interrupted-Agent Recovery ---

test('sequential agent handoff and continuation without repeating verified work', async () => {
  const db = createSimulatedContinuityDb();
  const service = createAgentWorkContinuityService(createSupabaseContinuityAdapters());
  const principal = { id: 'principal-seq' };

  // Agent A acquires atomic claim, completes part 1, hits warning threshold, checkpoints, and releases.
  const claimA = await db.rpc('atax_work_node_claim_socket_v1', {
    level_in: 'task',
    socket_id_in: 'task-seq-1',
    actor_id_in: 'agent-a',
    lease_seconds_in: 120,
  });
  assert.equal(claimA.claimed, true);

  await service.checkpointBeforeRelease(
    {
      socketType: 'task',
      socketId: 'task-seq-1',
      agentId: 'agent-a',
      agentRunId: 'run-a',
      handoffId: 'handoff-1',
      reason: 'budget_warning',
      status: 'ready_for_handoff',
      summary: 'Completed schema and unit tests; integration wiring remains.',
      completed: ['Schema migration', 'Contract unit tests'],
      remaining: ['Wire MCP worker route'],
      findings: ['All 4 continuity RPCs require service_role grants'],
      blockers: [],
      nextAction: 'Register tools in worker.mjs and run full suite.',
      usage: { input_tokens: 6500, output_tokens: 2000, accounting_mode: 'provider_reported' },
      budget: { max_tokens: 10000, consumed_tokens: 8500, reserved_tokens: 0, warning_ratio: 0.2 },
    },
    { principal, db },
  );

  const releaseA = await db.rpc('task_ledger_release_claim', {
    level_in: 'task',
    socket_id_in: 'task-seq-1',
    claim_token_in: claimA.claimToken,
  });
  assert.equal(releaseA.released, true);

  // Agent B rehydrates recovery context (bounded journal + latest budget), acquires canonical claim, continues.
  const recovery = await service.prepareRecoveryContext(
    { socketType: 'task', socketId: 'task-seq-1' },
    { principal, db },
  );
  assert.equal(recovery.journal_read_before_claim, true);
  assert.equal(recovery.claim_required_before_execution, true);
  assert.deepEqual(recovery.journal.bounded_summary.completed_work, ['Schema migration', 'Contract unit tests']);
  assert.deepEqual(recovery.journal.bounded_summary.remaining_work, ['Wire MCP worker route']);
  assert.equal(recovery.journal.bounded_summary.recommended_next_action, 'Register tools in worker.mjs and run full suite.');
  assert.equal(recovery.latest_budget.state, 'handoff_recommended');

  const claimB = await db.rpc('atax_work_node_claim_socket_v1', {
    level_in: 'task',
    socket_id_in: 'task-seq-1',
    actor_id_in: 'agent-b',
    lease_seconds_in: 120,
  });
  assert.equal(claimB.claimed, true);

  await service.appendJournalEntry(
    {
      socket_type: 'task',
      socket_id: 'task-seq-1',
      agent_id: 'agent-b',
      agent_run_id: 'run-b',
      handoff_id: 'handoff-1',
      event_type: 'progress',
      status: 'completed',
      summary: 'Finished remaining worker route wiring without repeating schema work.',
      completed: ['Wire MCP worker route'],
      remaining: [],
      next_action: 'Ready for independent verification.',
    },
    { principal, db },
  );

  const finalJournal = await service.getJournal(
    { socket_type: 'task', socket_id: 'task-seq-1' },
    { principal, db },
  );
  assert.equal(finalJournal.entries.length, 2);
  assert.deepEqual(finalJournal.bounded_summary.completed_work, [
    'Schema migration',
    'Contract unit tests',
    'Wire MCP worker route',
  ]);
  assert.deepEqual(finalJournal.bounded_summary.remaining_work, []);
});

test('interrupted-agent recovery: lease expires after crash, journal persists, new agent recovers cleanly', async () => {
  const db = createSimulatedContinuityDb();
  const service = createAgentWorkContinuityService(createSupabaseContinuityAdapters());
  const principal = { id: 'principal-crash' };

  const claim1 = await db.rpc('atax_work_node_claim_socket_v1', {
    level_in: 'task',
    socket_id_in: 'task-crash-1',
    actor_id_in: 'agent-crashed',
    lease_seconds_in: 60,
  });
  assert.equal(claim1.claimed, true);

  await service.appendJournalEntry(
    {
      socket_type: 'task',
      socket_id: 'task-crash-1',
      agent_id: 'agent-crashed',
      agent_run_id: 'run-crashed',
      status: 'partially_completed',
      summary: 'Parsed input dataset before unexpected timeout.',
      completed: ['Dataset parsing'],
      remaining: ['Generate summary artifact'],
      blockers: ['Upstream API timeout'],
      next_action: 'Retry summary generation from parsed dataset.',
    },
    { principal, db },
  );

  // While lease is active, another agent cannot bypass the atomic claim even though journal exists.
  const prematureClaim = await db.rpc('atax_work_node_claim_socket_v1', {
    level_in: 'task',
    socket_id_in: 'task-crash-1',
    actor_id_in: 'agent-recovery',
    lease_seconds_in: 60,
  });
  assert.equal(prematureClaim.claimed, false);

  // Simulate lease expiry after unexpected stop; journal cannot revive expired claim.
  db.activeClaims.get('task:task-crash-1').expiresAt = Date.now() - 1000;
  const staleRelease = await db.rpc('task_ledger_release_claim', {
    level_in: 'task',
    socket_id_in: 'task-crash-1',
    claim_token_in: 'wrong-token',
  });
  assert.equal(staleRelease.released, false);

  // Recovery agent rehydrates journal, sees blocker + remaining work, acquires canonical claim.
  const recovery = await service.prepareRecoveryContext(
    { socketType: 'task', socketId: 'task-crash-1' },
    { principal, db },
  );
  assert.deepEqual(recovery.journal.bounded_summary.blockers, ['Upstream API timeout']);
  assert.deepEqual(recovery.journal.bounded_summary.remaining_work, ['Generate summary artifact']);

  const recoveredClaim = await db.rpc('atax_work_node_claim_socket_v1', {
    level_in: 'task',
    socket_id_in: 'task-crash-1',
    actor_id_in: 'agent-recovery',
    lease_seconds_in: 60,
  });
  assert.equal(recoveredClaim.claimed, true);
  assert.equal(recoveredClaim.actorId, 'agent-recovery');
});

// --- 4. Concurrent Claims & Journal Writes ---

test('concurrent claims enforce single winner and concurrent journal writes remain append-only', async () => {
  const db = createSimulatedContinuityDb();
  const service = createAgentWorkContinuityService(createSupabaseContinuityAdapters());
  const principal = { id: 'principal-conc' };

  const [c1, c2, c3] = await Promise.all([
    db.rpc('atax_work_node_claim_socket_v1', { level_in: 'task', socket_id_in: 'task-race', actor_id_in: 'a1', lease_seconds_in: 60 }),
    db.rpc('atax_work_node_claim_socket_v1', { level_in: 'task', socket_id_in: 'task-race', actor_id_in: 'a2', lease_seconds_in: 60 }),
    db.rpc('atax_work_node_claim_socket_v1', { level_in: 'task', socket_id_in: 'task-race', actor_id_in: 'a3', lease_seconds_in: 60 }),
  ]);
  const winners = [c1, c2, c3].filter((c) => c.claimed);
  assert.equal(winners.length, 1);

  await Promise.all([
    service.appendJournalEntry({ socket_type: 'task', socket_id: 'task-race', agent_id: 'a1', agent_run_id: 'r1', summary: 'Write 1' }, { principal, db }),
    service.appendJournalEntry({ socket_type: 'task', socket_id: 'task-race', agent_id: 'a1', agent_run_id: 'r1', summary: 'Write 2' }, { principal, db }),
    service.appendJournalEntry({ socket_type: 'task', socket_id: 'task-race', agent_id: 'a1', agent_run_id: 'r1', summary: 'Write 3' }, { principal, db }),
  ]);
  const list = await service.getJournal({ socket_type: 'task', socket_id: 'task-race' }, { principal, db });
  assert.equal(list.entries.length, 3);
  assert.equal(new Set(list.entries.map((e) => e.entry_id)).size, 3);
});

// --- 5. Stable Pagination & Bounded Journal Hydration ---

test('stable journal pagination handles identical timestamps deterministically and bounds hydration', async () => {
  const db = createSimulatedContinuityDb();
  const service = createAgentWorkContinuityService(createSupabaseContinuityAdapters());
  const principal = { id: 'principal-page' };
  const sameTs = '2026-12-13T12:00:00.000Z';

  for (let i = 1; i <= 7; i += 1) {
    await service.appendJournalEntry(
      {
        socket_type: 'goal',
        socket_id: 'goal-paged',
        agent_id: 'agent-p',
        agent_run_id: `run-${i}`,
        summary: `Checkpoint ${i}`,
        completed: [`Item ${i}`],
        remaining: i < 7 ? [`Item ${i + 1}`] : [],
        metadata: { __test_created_at: sameTs },
      },
      { principal, db },
    );
  }

  const page1 = await service.getJournal({ socket_type: 'goal', socket_id: 'goal-paged', limit: 3 }, { principal, db });
  assert.equal(page1.entries.length, 3);
  assert.equal(page1.has_more, true);
  assert.ok(page1.next_cursor?.before_created_at);
  assert.ok(page1.next_cursor?.before_entry_id);
  assert.equal(page1.bounded_summary.truncated, true);

  const page2 = await service.getJournal(
    { socket_type: 'goal', socket_id: 'goal-paged', limit: 3, after: page1.next_cursor },
    { principal, db },
  );
  assert.equal(page2.entries.length, 3);
  assert.equal(page2.has_more, true);

  const page3 = await service.getJournal(
    { socket_type: 'goal', socket_id: 'goal-paged', limit: 3, after: page2.next_cursor },
    { principal, db },
  );
  assert.equal(page3.entries.length, 1);
  assert.equal(page3.has_more, false);
  assert.equal(page3.next_cursor, null);

  const allIds = [...page1.entries, ...page2.entries, ...page3.entries].map((e) => e.entry_id);
  assert.equal(allIds.length, 7);
  assert.equal(new Set(allIds).size, 7);

  // Bounded hydration caps recent_entries even if a caller passes a large array.
  const bounded = buildBoundedJournalSummary(page1.entries, { maxEntries: 2, nextCursor: page1.next_cursor });
  assert.equal(bounded.recent_entries.length, 2);
  assert.equal(bounded.truncated, true);
});

// --- 6. Context Budget Accounting, Exhaustion, Parent/Child Limits & No Double-Counting ---

test('budget projection warns near limit and hard-stops at exhaustion without bypassing atomic claim', async () => {
  const warning = normalizeContextBudget({ max_tokens: 10000, consumed_tokens: 8500 });
  assert.equal(warning.state, 'handoff_recommended');
  assert.equal(warning.remaining_tokens, 1500);
  assert.equal(warning.can_initiate_execution, true);

  const exhausted = normalizeContextBudget({ max_tokens: 1000, consumed_tokens: 900, reserved_tokens: 100 });
  assert.equal(exhausted.state, 'exhausted');
  assert.equal(exhausted.handoff_required, true);
  assert.equal(exhausted.can_initiate_execution, false);

  const db = createSimulatedContinuityDb();
  const service = createAgentWorkContinuityService(createSupabaseContinuityAdapters());
  const principal = { id: 'principal-budget' };
  const ckpt = await service.checkpointBudget(
    {
      socket_type: 'task',
      socket_id: 'task-ex',
      agent_id: 'agent-x',
      agent_run_id: 'run-x',
      max_tokens: 1000,
      consumed_tokens: 1000,
    },
    { principal, db },
  );
  assert.equal(ckpt.budget.state, 'exhausted');
  assert.equal(ckpt.stop_policy.allow_new_execution, false);
  assert.equal(ckpt.stop_policy.release_claim_required, true);
  assert.equal(ckpt.stop_policy.atomic_claim_bypass_permitted, false);
});

test('token accounting: reservation, provider reconciliation, labeled estimates, fallback, and no duplicate accounting', async () => {
  const tracker = createRunBudgetTracker({ maxTokens: 1000, warningRatio: 0.2, maxTurnsFallback: 5 });

  // 1. Reserve in-flight tokens and reconcile with provider-reported actual usage.
  const res1 = tracker.reserve(300, 'call-1');
  assert.equal(res1.budget.reserved_tokens, 300);
  assert.equal(res1.budget.remaining_tokens, 700);

  const rec1 = tracker.reconcile('call-1', {
    actualUsage: { input_tokens: 200, output_tokens: 100 },
    usageEventId: 'evt-1',
  });
  assert.equal(rec1.delta_tokens, 300);
  assert.equal(rec1.budget.consumed_tokens, 300);
  assert.equal(rec1.budget.reserved_tokens, 0);
  assert.equal(rec1.budget.accounting_mode, 'provider_reported');
  assert.equal(rec1.budget.is_estimate, false);

  // 2. Duplicate usageEventId is ignored (no duplicate token accounting).
  const dup = tracker.reconcile('call-1', {
    actualUsage: { total_tokens: 300 },
    usageEventId: 'evt-1',
  });
  assert.equal(dup.duplicate_usage_event, true);
  assert.equal(dup.delta_tokens, 0);
  assert.equal(dup.budget.consumed_tokens, 300);

  // 3. Explicit estimate is clearly labeled when provider usage is unavailable.
  tracker.reserve(250, 'call-2');
  const rec2 = tracker.reconcile('call-2', { estimatedTokens: 250, usageEventId: 'evt-2' });
  assert.equal(rec2.budget.accounting_mode, 'estimated');
  assert.equal(rec2.budget.is_estimate, true);
  assert.equal(rec2.budget.consumed_tokens, 550);

  // 4. Failed call releases reservation without phantom token consumption.
  tracker.reserve(200, 'call-failed');
  assert.equal(tracker.snapshot().reserved_tokens, 200);
  tracker.releaseReservation('call-failed');
  assert.equal(tracker.snapshot().reserved_tokens, 0);
  assert.equal(tracker.snapshot().consumed_tokens, 550);

  // 5. Bounded-turn fallback when neither provider usage nor estimate is available -> reaches warning/exhaustion.
  const rec3 = tracker.reconcile(null, { usageEventId: 'evt-3' }); // +200 -> 750
  assert.equal(rec3.budget.accounting_mode, 'bounded_turn_fallback');
  const rec4 = tracker.reconcile(null, { usageEventId: 'evt-4' }); // +200 -> 950 (remaining 50 <= 20%)
  assert.equal(rec4.should_checkpoint, true);
  const rec5 = tracker.reconcile(null, { usageEventId: 'evt-5' }); // +200 -> 1150 (remaining 0 -> exhausted)
  assert.equal(rec5.must_stop, true);
  assert.equal(tracker.canExecute(), false);
  assert.throws(() => tracker.reserve(10, 'call-after-exhaustion'), (e) => e.code === 'budget_exhausted');

  // Durable RPC also deduplicates usage_event_id.
  const db = createSimulatedContinuityDb();
  const service = createAgentWorkContinuityService(createSupabaseContinuityAdapters());
  const principal = { id: 'principal-dedup' };
  const c1 = await service.checkpointBudget(
    { socket_type: 'task', socket_id: 't1', agent_id: 'a1', agent_run_id: 'r1', max_tokens: 1000, delta_tokens: 250, usage_event_id: 'u-1' },
    { principal, db },
  );
  const c2 = await service.checkpointBudget(
    { socket_type: 'task', socket_id: 't1', agent_id: 'a1', agent_run_id: 'r1', max_tokens: 1000, delta_tokens: 250, usage_event_id: 'u-1' },
    { principal, db },
  );
  assert.equal(c1.budget.consumed_tokens, 250);
  assert.equal(c2.budget.consumed_tokens, 250);
  assert.equal(c2.budget.duplicate_usage_event, true);
});

test('parent/child budget limits cap child by parent remaining without double-counting physical tokens', async () => {
  const parentTracker = createRunBudgetTracker({ maxTokens: 10000, consumedTokens: 7000 });
  const childCap = parentTracker.deriveChildBudgetCap(5000);
  assert.equal(childCap.max_tokens, 3000);
  assert.equal(childCap.parent_capped, true);
  assert.equal(childCap.double_counted, false);
  // Parent's own consumed_tokens is NOT incremented by child allocation.
  assert.equal(parentTracker.snapshot().consumed_tokens, 7000);

  // Durable RPC enforces the same parent/child cap.
  const db = createSimulatedContinuityDb();
  const service = createAgentWorkContinuityService(createSupabaseContinuityAdapters());
  const principal = { id: 'principal-pc' };

  await service.checkpointBudget(
    { socket_type: 'goal', socket_id: 'goal-1', agent_id: 'goal-agent', agent_run_id: 'goal-run-1', max_tokens: 10000, consumed_tokens: 7500 },
    { principal, db },
  );
  const childCkpt = await service.checkpointBudget(
    {
      socket_type: 'task',
      socket_id: 'task-1',
      agent_id: 'task-agent',
      agent_run_id: 'task-run-1',
      max_tokens: 6000,
      consumed_tokens: 500,
      parent_socket_type: 'goal',
      parent_socket_id: 'goal-1',
      parent_agent_run_id: 'goal-run-1',
    },
    { principal, db },
  );
  assert.equal(childCkpt.budget.max_tokens, 2500);
  assert.equal(childCkpt.budget.parent_capped, true);
  assert.equal(childCkpt.budget.remaining_tokens, 2000);

  // Parent consumed_tokens remains 7500 (never double-counted with child's 500 physical tokens).
  const parentAfter = await service.getBudget(
    { socket_type: 'goal', socket_id: 'goal-1', agent_run_id: 'goal-run-1' },
    { principal, db },
  );
  assert.equal(parentAfter.consumed_tokens, 7500);
});

// --- 7. Fail-Closed Validation, Handoff Envelope & Independent Verification ---

test('invalid budget and missing journal identity fail closed', () => {
  assert.throws(() => normalizeContextBudget({ max_tokens: -1 }), AgentWorkContinuityError);
  assert.throws(() => normalizeJournalEntry({ socket_type: 'vision' }), AgentWorkContinuityError);
});

test('handoff carries latest journal state, external-host dispatch, and mandatory independent verification', () => {
  const entry = {
    socket_type: 'goal',
    socket_id: 'goal-1',
    agent_id: 'agent-a',
    agent_run_id: 'run-a',
    status: 'partially_completed',
    summary: 'Decomposed work.',
    completed: ['API tasks'],
    remaining: ['Persistence'],
  };
  const envelope = buildContinuityHandoffEnvelope({
    socketType: 'goal',
    socketId: 'goal-1',
    agentId: 'agent-a',
    agentRunId: 'run-a',
    budget: { max_tokens: 5000, consumed_tokens: 4000 },
    journal: [entry],
  });
  assert.equal(envelope.latest_progress.remaining[0], 'Persistence');
  assert.equal(envelope.dispatch.mode, 'external_agent_handoff_request');
  assert.equal(envelope.dispatch.atax_spawns_or_schedules_agent, false);
  assert.equal(envelope.independent_verification_required, true);
  assert.equal(envelope.self_verification_allowed, false);
  assert.deepEqual(envelope.acceptance_criteria, []);
});

test('service refuses fake durability when persistence adapters are absent', async () => {
  const service = createAgentWorkContinuityService();
  await assert.rejects(
    service.appendJournalEntry({
      socket_type: 'task',
      socket_id: 'task-1',
      agent_id: 'agent-a',
      agent_run_id: 'run-a',
      summary: 'Progress',
    }),
    (e) => e.code === 'adapter_not_implemented',
  );
});

test('service adapters receive trusted principal scope for every durable operation', async () => {
  const seen = [];
  const service = createAgentWorkContinuityService({
    appendJournalEntry: async ({ entry }) => {
      seen.push(entry.principal_id);
      return { ok: true };
    },
    listJournalEntries: async ({ principalId }) => {
      seen.push(principalId);
      return [];
    },
    checkpointBudget: async ({ principalId, budget }) => {
      seen.push(principalId);
      return budget;
    },
  });
  const principal = { id: 'principal-123' };
  await service.appendJournalEntry(
    { socket_type: 'task', socket_id: 'task-1', agent_id: 'agent-a', agent_run_id: 'run-a', summary: 'checkpoint' },
    { principal },
  );
  await service.getJournal({ socket_type: 'task', socket_id: 'task-1' }, { principal });
  await service.checkpointBudget(
    { socket_type: 'task', socket_id: 'task-1', agent_id: 'agent-a', agent_run_id: 'run-a', max_tokens: 1000 },
    { principal },
  );
  assert.deepEqual(seen, ['principal-123', 'principal-123', 'principal-123']);
});

test('service rejects durable journal access without an authenticated principal', async () => {
  const service = createAgentWorkContinuityService({
    appendJournalEntry: async () => ({ ok: true }),
  });
  await assert.rejects(
    service.appendJournalEntry({
      socket_type: 'task',
      socket_id: 'task-1',
      agent_id: 'agent-a',
      agent_run_id: 'run-a',
      summary: 'checkpoint',
    }),
    (error) => error.code === 'principal_required',
  );
});

// --- 8. MCP Surface, 7-Module Preservation, Scope Enforcement & RPC Allowlisting ---

test('CANONICAL_RPC_ALLOWLIST includes all 4 continuity RPCs and tools preserve 7-module MCP surface', async () => {
  for (const rpc of [
    'atax_work_socket_agent_journal_append_v1',
    'atax_work_socket_agent_journal_list_v1',
    'atax_work_socket_agent_budget_checkpoint_v1',
    'atax_work_socket_agent_budget_get_v1',
  ]) {
    assert.equal(CANONICAL_RPC_ALLOWLIST.has(rpc), true, `Missing ${rpc} in CANONICAL_RPC_ALLOWLIST`);
  }

  // Verify tool definitions and scopes.
  const db = createSimulatedContinuityDb();
  const service = createAgentWorkContinuityService(createSupabaseContinuityAdapters());
  const tools = createAgentWorkContinuityTools(service);
  assert.deepEqual(
    tools.map((t) => [t.name, t.scope]),
    [
      ['atax_work_socket_agent_journal_append', 'atax:write'],
      ['atax_work_socket_agent_journal_get', 'atax:read'],
      ['atax_work_socket_agent_budget_checkpoint', 'atax:write'],
    ],
  );

  // Verify live MCP worker exposes exactly 7 top-level module tools and routes continuity ops under atax_module_worksockets.
  const testToken = 'continuity-test-token-1234567890';
  const testTokenSha = createHash('sha256').update(testToken).digest('hex');
  const mockSupabaseKey = ['test', 'supabase', 'fixture', 'key'].join('-');
  const makeEnv = (scopes = 'atax:read atax:write') => ({
    SUPABASE_URL: 'https://vcaerawuwffziufvpbvw.supabase.co',
    SUPABASE_SERVICE_ROLE_KEY: mockSupabaseKey,
    ATAX_SUPABASE_URL: 'https://vcaerawuwffziufvpbvw.supabase.co',
    ATAX_SUPABASE_SECRET_KEY: mockSupabaseKey,
    MCP_SHARED_TOKEN_SHA256: testTokenSha,
    MCP_SHARED_SUBJECT: 'mcp-principal-1',
    MCP_SHARED_SCOPES: scopes,
    MCP_TOOL_SURFACE: 'modules',
    MCP_ALLOWED_ORIGINS: 'https://client.example',
  });

  const handler = createHandler(
    async (url, opts) => {
      const u = String(url);
      if (u.includes('/rest/v1/rpc/')) {
        const rpcName = u.split('/rest/v1/rpc/')[1].split('?')[0];
        const body = opts?.body ? JSON.parse(opts.body) : {};
        const data = await db.rpc(rpcName, body);
        return new Response(JSON.stringify(data), { status: 200, headers: { 'content-type': 'application/json' } });
      }
      return new Response(JSON.stringify({ ok: true }), { status: 200, headers: { 'content-type': 'application/json' } });
    },
    (() => {
      const handleSessionRpc = createSessionBindingRpcHandler();
      const wrappedDb = {
        ...db,
        rpc: async (name, params = {}) => {
          const out = handleSessionRpc(name, params);
          if (out.handled) return out.value;
          return db.rpc(name, params);
        },
      };
      return async (rawEnv) => ({ ...rawEnv, __ledgerDb: wrappedDb });
    })(),
  );

  const mcpCall = async (method, params = {}, scopes = 'atax:read atax:write') => {
    const sessionId = 'continuity-test-session';
    if (method === 'tools/call') {
      await ensureTestWorkingBrainSession(handler, makeEnv('atax:read atax:write'), { token: testToken, sessionId, workspaceName: 'Continuity Test Workspace', url: 'https://atax.test/mcp' });
    }
    const res = await handler(
      new Request('https://atax.test/mcp', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${testToken}`,
          'Mcp-Session-Id': sessionId,
        },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
      }),
      makeEnv(scopes),
    );
    return res.json();
  };

  const listed = await mcpCall('tools/list');
  assert.deepEqual(listed.result.tools.map((t) => t.name), [...PUBLIC_MCP_TOOL_NAMES]);

  const ops = await mcpCall('tools/call', {
    name: 'atax_workflow',
    arguments: { operation: 'operations.list' },
  });
  const opNames = ops.result.structuredContent.result.operations.map((o) => o.name);
  assert.ok(opNames.includes('execute'));
  assert.ok(opNames.includes('discover'));

  // End-to-end MCP round-trip through atax_module_worksockets!
  const appended = await mcpCall('tools/call', {
    name: 'atax_module_brains',
    arguments: {
      operation: 'atax_work_socket_agent_journal_append',
      input: {
        socket_type: 'task',
        socket_id: 'task-mcp-1',
        agent_id: 'external-ide-agent',
        agent_run_id: 'ide-run-1',
        status: 'partially_completed',
        summary: 'Implemented continuity endpoints',
        completed: ['MCP tools'],
        remaining: ['Verify worker bundle'],
        next_action: 'Run wrangler bundle check',
      },
    },
  });
  assert.equal(appended.result.structuredContent.result.ok, true);

  const fetched = await mcpCall('tools/call', {
    name: 'atax_module_brains',
    arguments: {
      operation: 'atax_work_socket_agent_journal_get',
      input: { socket_type: 'task', socket_id: 'task-mcp-1', limit: 10 },
    },
  });
  assert.equal(fetched.result.structuredContent.result.entries.length, 1);
  assert.equal(fetched.result.structuredContent.result.entries[0].agent_id, 'external-ide-agent');

  const budgeted = await mcpCall('tools/call', {
    name: 'atax_module_brains',
    arguments: {
      operation: 'atax_work_socket_agent_budget_checkpoint',
      input: {
        socket_type: 'task',
        socket_id: 'task-mcp-1',
        agent_id: 'external-ide-agent',
        agent_run_id: 'ide-run-1',
        max_tokens: 16000,
        consumed_tokens: 13500,
      },
    },
  });
  assert.equal(budgeted.result.structuredContent.result.budget.state, 'handoff_recommended');
  assert.equal(budgeted.result.structuredContent.result.stop_policy.prepare_handoff, true);

  // Scope enforcement: read-only principal is denied write operations.
  const deniedWrite = await mcpCall(
    'tools/call',
    {
      name: 'atax_module_brains',
      arguments: {
        operation: 'atax_work_socket_agent_journal_append',
        input: {
          socket_type: 'task',
          socket_id: 'task-mcp-1',
          agent_id: 'readonly-agent',
          agent_run_id: 'ro-1',
          summary: 'Should be rejected',
        },
      },
    },
    'atax:read',
  );
  assert.equal(deniedWrite.result.isError, true);
});
