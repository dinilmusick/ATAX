import type { AtaxWorkerRecord } from './ataxWorkerRegistry';

export interface WorkTriggerDispatchCandidate {
  worker: AtaxWorkerRecord;
  score: number;
  reasons: string[];
}

export interface WorkTriggerDispatcher {
  chooseWorker(
    workers: AtaxWorkerRecord[],
    trigger: { priority: number; workSocketType: string | null; workSocketId: string | null }
  ): WorkTriggerDispatchCandidate | null;
}

/**
 * Policy boundary for single-worker dispatch.
 *
 * This is deliberately not the full scheduler. The completing implementation
 * must add the canonical eligibility query, stale-worker reconciliation,
 * utilization/capacity scoring, atomic claim/retry behavior and event delivery.
 */
export function createWorkTriggerDispatcher(): WorkTriggerDispatcher {
  return {
    chooseWorker(workers, trigger) {
      const eligible = workers.filter(worker => worker.status === 'active');
      if (!eligible.length) return null;

      const ranked = eligible.map(worker => {
        const utilizationPenalty = worker.active_invocations * 100;
        const recencyPenalty = worker.last_used_at
          ? Math.max(0, Date.now() - Date.parse(worker.last_used_at)) / 1000
          : 0;
        const score = utilizationPenalty - Math.min(recencyPenalty, 60) - trigger.priority;
        return {
          worker,
          score,
          reasons: [
            'worker is active',
            'lower active invocation count is preferred',
            'less recently used workers are preferred',
          ],
        };
      });

      ranked.sort((a, b) => a.score - b.score || a.worker.worker_id.localeCompare(b.worker.worker_id));
      return ranked[0] ?? null;
    },
  };
}
