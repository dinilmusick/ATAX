import type { AtaxWorkerRecord } from './ataxWorkerRegistry';
import {
  claimNextTriggerBalanced,
  computeWorkerBalanceScore,
  DEFAULT_WORKER_STALE_AFTER_SECONDS,
  type AtaxWorkerBalanceClaim,
  type AtaxWorkerBalanceOptions,
  type AtaxWorkerBalancerDb,
} from './ataxWorkerBalancer';

export interface WorkTriggerDispatchCandidate {
  worker: AtaxWorkerRecord;
  score: number;
  reasons: string[];
}

export interface WorkTriggerDispatchRequest {
  priority: number;
  workSocketType: string | null;
  workSocketId: string | null;
  preferredRegion?: string | null;
  requiredCapabilities?: string[];
  staleAfterSeconds?: number;
  nowMs?: number;
}

export interface WorkTriggerDispatcher {
  chooseWorker(
    workers: AtaxWorkerRecord[],
    trigger: WorkTriggerDispatchRequest
  ): WorkTriggerDispatchCandidate | null;
  claimBalanced(
    db: AtaxWorkerBalancerDb,
    triggerId?: string | null,
    options?: AtaxWorkerBalanceOptions
  ): Promise<AtaxWorkerBalanceClaim>;
}

/**
 * Policy boundary for single-worker balanced dispatch.
 *
 * For production arbitration, call `claimBalanced(db, ...)` so Supabase enforces
 * atomic `FOR UPDATE SKIP LOCKED` selection via `atax_work_trigger_claim_balanced_v1`.
 * `chooseWorker()` mirrors the exact same proportional capacity/usage scoring,
 * capacity ceilings, staleness threshold, and region/capability filters for
 * deterministic evaluation and testing.
 */
export function createWorkTriggerDispatcher(): WorkTriggerDispatcher {
  return {
    chooseWorker(workers, trigger) {
      const nowMs = trigger.nowMs ?? Date.now();
      const staleAfterMs = Math.max(15, trigger.staleAfterSeconds ?? DEFAULT_WORKER_STALE_AFTER_SECONDS) * 1000;
      const preferredRegion = String(trigger.preferredRegion || '').trim();
      const requiredCaps = Array.isArray(trigger.requiredCapabilities)
        ? trigger.requiredCapabilities.map((c) => String(c).trim()).filter(Boolean)
        : [];

      const eligible = workers.filter((worker) => {
        if (worker.status !== 'active') return false;
        const hbMs = Date.parse(worker.last_heartbeat_at || '');
        if (!Number.isFinite(hbMs) || nowMs - hbMs >= staleAfterMs) return false;

        const maxConc = Math.max(1, Math.floor(Number(worker.max_concurrency ?? 1) || 1));
        if (worker.active_invocations >= maxConc) return false;

        if (preferredRegion) {
          const workerRegion = String(worker.metadata?.region || '').trim();
          if (workerRegion !== preferredRegion) return false;
        }

        if (requiredCaps.length > 0) {
          const rawCaps = worker.metadata?.capabilities;
          const workerCaps = Array.isArray(rawCaps) ? new Set(rawCaps.map(String)) : new Set<string>();
          for (const cap of requiredCaps) {
            if (!workerCaps.has(cap)) return false;
          }
        }

        return true;
      });

      if (!eligible.length) return null;

      const ranked = eligible.map((worker) => {
        const score = computeWorkerBalanceScore({
          usageWindowInvocations: worker.usage_window_invocations ?? 0,
          usageWindowUnits: worker.usage_window_units ?? 0,
          activeInvocations: worker.active_invocations,
          dispatchWeight: worker.dispatch_weight ?? 1,
          maxConcurrency: worker.max_concurrency ?? 1,
        });
        const reasons = [
          'worker is active and within heartbeat freshness threshold',
          'worker has available concurrency capacity',
          'selected by lowest proportional usage/capacity score',
        ];
        if (preferredRegion) reasons.push(`matched preferred region ${preferredRegion}`);
        if (requiredCaps.length > 0) reasons.push(`matched required capabilities (${requiredCaps.join(', ')})`);
        return { worker, score, reasons };
      });

      ranked.sort((a, b) => {
        if (a.score !== b.score) return a.score - b.score;
        const aAssign = a.worker.last_assignment_at ? Date.parse(a.worker.last_assignment_at) : -Infinity;
        const bAssign = b.worker.last_assignment_at ? Date.parse(b.worker.last_assignment_at) : -Infinity;
        if (aAssign !== bAssign) return aAssign - bAssign;
        const aUsed = a.worker.last_used_at ? Date.parse(a.worker.last_used_at) : -Infinity;
        const bUsed = b.worker.last_used_at ? Date.parse(b.worker.last_used_at) : -Infinity;
        if (aUsed !== bUsed) return aUsed - bUsed;
        return a.worker.worker_id.localeCompare(b.worker.worker_id);
      });

      return ranked[0] ?? null;
    },

    claimBalanced(db, triggerId = null, options = {}) {
      return claimNextTriggerBalanced(db, triggerId, options);
    },
  };
}
