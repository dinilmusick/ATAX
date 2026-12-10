import {
  claimNextTriggerBalanced,
  recordWorkerUsage,
  type AtaxWorkerBalanceClaim,
  type AtaxWorkerBalanceOptions,
  type AtaxWorkerBalancerDb,
} from './ataxWorkerBalancer';

export interface AtaxWorkTrigger {
  trigger_id: string;
  trigger_type: string;
  payload: Record<string, unknown>;
  priority: number;
  status: 'queued' | 'claimed' | 'running' | 'completed' | 'failed' | 'cancelled' | 'expired';
  target_worker_id: string | null;
  claimed_worker_id: string | null;
  work_socket_type: string | null;
  work_socket_id: string | null;
  attempt_count: number;
  expires_at: string | null;
}

export interface AtaxWorkTriggerService {
  create(input: {
    triggerType: string;
    payload?: Record<string, unknown>;
    priority?: number;
    expiresAt?: string;
    workSocketType?: string;
    workSocketId?: string;
    metadata?: Record<string, unknown>;
  }): Promise<AtaxWorkTrigger>;
  claim(triggerId: string, workerId: string): Promise<{ claimed: boolean; trigger?: AtaxWorkTrigger; reason?: string }>;
  claimBalanced(
    triggerId?: string | null,
    options?: AtaxWorkerBalanceOptions,
  ): Promise<AtaxWorkerBalanceClaim>;
  recordUsage(
    workerId: string,
    options?: {
      triggerId?: string | null;
      usageUnits?: number;
      durationMs?: number | null;
      metadata?: Record<string, unknown>;
    },
  ): Promise<Record<string, unknown>>;
  finish(input: {
    triggerId: string;
    workerId: string;
    success: boolean;
    error?: Record<string, unknown>;
    metadata?: Record<string, unknown>;
  }): Promise<AtaxWorkTrigger>;
}

/**
 * Work Triggers are backend events, not a broadcast channel.
 * Dispatcher invariant: one queued trigger -> one claimed worker.
 * Prefer `claimBalanced` whenever fleet-wide proportional balancing applies.
 */
export function createAtaxWorkTriggerService(db: AtaxWorkerBalancerDb): AtaxWorkTriggerService {
  return {
    async create(input) {
      return (await db.rpc('atax_work_trigger_create_v1', {
        trigger_type_in: input.triggerType,
        payload_in: input.payload ?? {},
        priority_in: input.priority ?? 0,
        expires_at_in: input.expiresAt ?? null,
        work_socket_type_in: input.workSocketType ?? null,
        work_socket_id_in: input.workSocketId ?? null,
        metadata_in: input.metadata ?? {},
      })) as AtaxWorkTrigger;
    },
    async claim(triggerId, workerId) {
      return (await db.rpc('atax_work_trigger_claim_v1', {
        trigger_id_in: triggerId,
        worker_id_in: workerId,
      })) as { claimed: boolean; trigger?: AtaxWorkTrigger; reason?: string };
    },
    claimBalanced(triggerId = null, options = {}) {
      return claimNextTriggerBalanced(db, triggerId, options);
    },
    recordUsage(workerId, options = {}) {
      return recordWorkerUsage(db, workerId, options);
    },
    async finish(input) {
      return (await db.rpc('atax_work_trigger_finish_v1', {
        trigger_id_in: input.triggerId,
        worker_id_in: input.workerId,
        success_in: input.success,
        error_in: input.error ?? null,
        metadata_in: input.metadata ?? null,
      })) as AtaxWorkTrigger;
    },
  };
}
