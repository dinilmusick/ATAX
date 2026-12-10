/**
 * ATAX worker usage-balancing foundation.
 *
 * The database is the arbitration point: selection is atomic and proportional
 * to worker capacity. This module contains no scheduler and never spawns work.
 */

export interface AtaxWorkerBalanceClaim {
  claimed: boolean;
  reason?: string;
  trigger?: Record<string, unknown>;
  worker?: Record<string, unknown>;
  worker_score?: number;
  balancing_window_seconds?: number;
}

export interface AtaxWorkerBalanceOptions {
  preferredRegion?: string | null;
  requiredCapabilities?: string[];
  staleAfterSeconds?: number;
}

export interface AtaxWorkerBalancerDb {
  rpc<T = unknown>(name: string, args?: Record<string, unknown>): Promise<T>;
}

export async function claimNextTriggerBalanced(
  db: AtaxWorkerBalancerDb,
  triggerId: string,
  options: AtaxWorkerBalanceOptions = {},
): Promise<AtaxWorkerBalanceClaim> {
  const result = await db.rpc<AtaxWorkerBalanceClaim>(
    'atax_work_trigger_claim_balanced_v1',
    {
      trigger_id_in: triggerId,
      preferred_region_in: options.preferredRegion ?? null,
      required_capabilities_in: options.requiredCapabilities ?? [],
      stale_after_seconds_in: options.staleAfterSeconds ?? 90,
    },
  );
  return result || { claimed: false, reason: 'empty_balancer_response' };
}

export async function recordWorkerUsage(
  db: AtaxWorkerBalancerDb,
  workerId: string,
  options: {
    triggerId?: string | null;
    usageUnits?: number;
    durationMs?: number | null;
    metadata?: Record<string, unknown>;
  } = {},
): Promise<Record<string, unknown>> {
  return db.rpc<Record<string, unknown>>('atax_worker_usage_record_v1', {
    worker_id_in: workerId,
    trigger_id_in: options.triggerId ?? null,
    usage_units_in: options.usageUnits ?? 1,
    duration_ms_in: options.durationMs ?? null,
    metadata_in: options.metadata ?? {},
  });
}

export async function resetWorkerUsageWindow(
  db: AtaxWorkerBalancerDb,
  workerId: string,
  windowSeconds = 86400,
): Promise<Record<string, unknown>> {
  return db.rpc<Record<string, unknown>>('atax_worker_usage_window_reset_v1', {
    worker_id_in: workerId,
    window_seconds_in: windowSeconds,
  });
}
