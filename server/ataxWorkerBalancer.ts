/**
 * ATAX worker usage-balancing foundation & fleet fairness telemetry.
 *
 * The database is the arbitration point: selection is atomic and proportional
 * to worker capacity. This module contains no scheduler and never spawns work.
 */

export const DEFAULT_WORKER_STALE_AFTER_SECONDS = 18000;
export const DEFAULT_USAGE_WINDOW_SECONDS = 86400;
export const DEFAULT_CF_WORKER_MAX_CONCURRENCY = 4;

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
  rpc(name: string, args?: Record<string, unknown>): Promise<unknown>;
}

export interface WorkerRuntimeHeartbeatMetadata extends Record<string, unknown> {
  runtime: string;
  appUrl: string;
  max_concurrency: number;
  dispatch_weight: number;
  capabilities: string[];
  region?: string;
  heartbeat_reported_at: string;
}

export interface FleetBalanceWorkerInput {
  deploymentId: string;
  status: string;
  eligible: boolean;
  activeInvocations: number;
  maxConcurrency: number;
  dispatchWeight: number;
  usageWindowInvocations: number;
  usageWindowUnits: number;
}

export interface FleetBalanceWorkerMetrics {
  deploymentId: string;
  balanceScore: number;
  capacityShare: number;
  observedShare: number;
  concurrencyUtilization: number;
  saturated: boolean;
}

export interface FleetBalanceSummary {
  status: 'idle' | 'balanced' | 'skewed' | 'saturated';
  eligibleCount: number;
  saturatedCount: number;
  drainingCount: number;
  staleCount: number;
  totalActiveInvocations: number;
  totalMaxConcurrency: number;
  fleetConcurrencyUtilization: number;
  totalDispatchWeight: number;
  totalWindowInvocations: number;
  totalWindowUnits: number;
  jainFairnessIndex: number;
  imbalanceRatio: number | null;
  maxShareDeviation: number;
  windowSeconds: number;
  perDeployment: Record<string, FleetBalanceWorkerMetrics>;
}

export function computeWorkerBalanceScore(input: {
  usageWindowInvocations?: number;
  usageWindowUnits?: number;
  activeInvocations?: number;
  dispatchWeight?: number;
  maxConcurrency?: number;
}): number {
  const windowInvocations = Math.max(0, Number(input.usageWindowInvocations ?? 0) || 0);
  const windowUnits = Math.max(0, Number(input.usageWindowUnits ?? 0) || 0);
  const active = Math.max(0, Number(input.activeInvocations ?? 0) || 0);
  const weight = Math.max(0.001, Number(input.dispatchWeight ?? 1) || 1);
  const maxConc = Math.max(1, Math.floor(Number(input.maxConcurrency ?? 1) || 1));
  const score = (Math.max(windowInvocations, windowUnits) + active) / weight / maxConc;
  return Number(score.toFixed(6));
}

export function parsePositiveIntEnv(raw: unknown, fallback: number, min = 1, max = 1000): number {
  const n = Number(raw);
  if (!Number.isFinite(n) || n < min) return fallback;
  return Math.min(max, Math.max(min, Math.floor(n)));
}

export function parsePositiveNumberEnv(raw: unknown, fallback: number, min = 0.001, max = 1000): number {
  const n = Number(raw);
  if (!Number.isFinite(n) || n < min) return fallback;
  return Math.min(max, Math.max(min, n));
}

/**
 * Derives real runtime capacity & capability metadata from actual Cloudflare
 * Worker bindings and explicit configuration. Never fabricates cloud quotas or
 * unknown regions.
 */
export function buildWorkerRuntimeHeartbeatMetadata(
  env: Record<string, unknown>,
  options: { appUrl: string; cfColo?: string | null; runtime?: string }
): WorkerRuntimeHeartbeatMetadata {
  const runtime = options.runtime || 'cloudflare-worker';
  const maxConcurrency = parsePositiveIntEnv(
    env.ATAX_WORKER_MAX_CONCURRENCY,
    DEFAULT_CF_WORKER_MAX_CONCURRENCY,
    1,
    1000,
  );
  const dispatchWeight = parsePositiveNumberEnv(env.ATAX_WORKER_DISPATCH_WEIGHT, 1, 0.001, 1000);

  const capabilities = new Set<string>(['work-trigger', 'mcp', 'dashboard']);
  if (String(env.ATAX_SUPABASE_URL || '').trim() && String(env.ATAX_SUPABASE_SECRET_KEY || '').trim()) {
    capabilities.add('supabase-data-api');
  }
  if (env.AI && typeof env.AI === 'object') {
    capabilities.add('workers-ai');
  }
  if (env.ASSETS && typeof env.ASSETS === 'object') {
    capabilities.add('static-assets');
  }
  const extraCaps = String(env.ATAX_WORKER_CAPABILITIES || '')
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean);
  for (const cap of extraCaps) {
    capabilities.add(cap);
  }

  const rawRegion = String(
    env.ATAX_WORKER_REGION || env.CF_REGION || options.cfColo || ''
  ).trim();

  const meta: WorkerRuntimeHeartbeatMetadata = {
    runtime,
    appUrl: options.appUrl,
    max_concurrency: maxConcurrency,
    dispatch_weight: dispatchWeight,
    capabilities: Array.from(capabilities).sort(),
    heartbeat_reported_at: new Date().toISOString(),
  };
  if (rawRegion) {
    meta.region = rawRegion;
  }
  return meta;
}

export function computeFleetBalanceSummary(
  deployments: FleetBalanceWorkerInput[],
  windowSeconds = DEFAULT_USAGE_WINDOW_SECONDS,
): FleetBalanceSummary {
  let eligibleCount = 0;
  let saturatedCount = 0;
  let drainingCount = 0;
  let staleCount = 0;
  let totalActiveInvocations = 0;
  let totalMaxConcurrency = 0;
  let totalDispatchWeight = 0;
  let totalWindowInvocations = 0;
  let totalWindowUnits = 0;
  let totalEligibleCapacity = 0;
  let eligibleWindowInvocations = 0;

  for (const d of deployments) {
    const maxConc = Math.max(1, Math.floor(Number(d.maxConcurrency) || 1));
    const weight = Math.max(0.001, Number(d.dispatchWeight) || 1);
    const active = Math.max(0, Number(d.activeInvocations) || 0);
    const winInv = Math.max(0, Number(d.usageWindowInvocations) || 0);
    const winUnits = Math.max(0, Number(d.usageWindowUnits) || 0);

    totalActiveInvocations += active;
    totalWindowInvocations += winInv;
    totalWindowUnits += winUnits;

    if (d.status === 'draining') drainingCount += 1;
    if (d.status === 'stale' || d.status === 'disabled') staleCount += 1;
    if (d.eligible && d.status === 'active') {
      eligibleCount += 1;
      totalMaxConcurrency += maxConc;
      totalDispatchWeight += weight;
      totalEligibleCapacity += weight * maxConc;
      eligibleWindowInvocations += winInv;
      if (active >= maxConc) saturatedCount += 1;
    }
  }

  const perDeployment: Record<string, FleetBalanceWorkerMetrics> = {};
  const normalizedLoads: number[] = [];
  let maxShareDeviation = 0;

  for (const d of deployments) {
    const maxConc = Math.max(1, Math.floor(Number(d.maxConcurrency) || 1));
    const weight = Math.max(0.001, Number(d.dispatchWeight) || 1);
    const active = Math.max(0, Number(d.activeInvocations) || 0);
    const winInv = Math.max(0, Number(d.usageWindowInvocations) || 0);
    const winUnits = Math.max(0, Number(d.usageWindowUnits) || 0);
    const isEligible = d.eligible && d.status === 'active';
    const effectiveCap = weight * maxConc;
    const capacityShare = isEligible && totalEligibleCapacity > 0
      ? Number((effectiveCap / totalEligibleCapacity).toFixed(4))
      : 0;
    const observedShare = isEligible && eligibleWindowInvocations > 0
      ? Number((winInv / eligibleWindowInvocations).toFixed(4))
      : 0;
    const balanceScore = computeWorkerBalanceScore({
      usageWindowInvocations: winInv,
      usageWindowUnits: winUnits,
      activeInvocations: active,
      dispatchWeight: weight,
      maxConcurrency: maxConc,
    });

    perDeployment[d.deploymentId] = {
      deploymentId: d.deploymentId,
      balanceScore,
      capacityShare,
      observedShare,
      concurrencyUtilization: Number(Math.min(1, active / maxConc).toFixed(4)),
      saturated: active >= maxConc,
    };

    if (isEligible) {
      const normalizedLoad = Math.max(winInv, winUnits) / effectiveCap;
      normalizedLoads.push(normalizedLoad);
      if (eligibleWindowInvocations > 0) {
        maxShareDeviation = Math.max(maxShareDeviation, Math.abs(observedShare - capacityShare));
      }
    }
  }

  let jainFairnessIndex = 1;
  let imbalanceRatio: number | null = 1;

  if (normalizedLoads.length > 1) {
    const sum = normalizedLoads.reduce((acc, v) => acc + v, 0);
    const sumSq = normalizedLoads.reduce((acc, v) => acc + v * v, 0);
    if (sumSq > 0) {
      jainFairnessIndex = Number(((sum * sum) / (normalizedLoads.length * sumSq)).toFixed(4));
      const minLoad = Math.min(...normalizedLoads);
      const maxLoad = Math.max(...normalizedLoads);
      imbalanceRatio = minLoad > 0 ? Number((maxLoad / minLoad).toFixed(3)) : null;
    }
  }

  const fleetConcurrencyUtilization = totalMaxConcurrency > 0
    ? Number(Math.min(1, totalActiveInvocations / totalMaxConcurrency).toFixed(4))
    : 0;

  let status: FleetBalanceSummary['status'] = 'balanced';
  if (eligibleCount > 0 && saturatedCount === eligibleCount) {
    status = 'saturated';
  } else if (totalWindowInvocations === 0 && totalActiveInvocations === 0) {
    status = 'idle';
  } else if (eligibleCount >= 2 && jainFairnessIndex < 0.85) {
    status = 'skewed';
  }

  return {
    status,
    eligibleCount,
    saturatedCount,
    drainingCount,
    staleCount,
    totalActiveInvocations,
    totalMaxConcurrency,
    fleetConcurrencyUtilization,
    totalDispatchWeight: Number(totalDispatchWeight.toFixed(3)),
    totalWindowInvocations,
    totalWindowUnits: Number(totalWindowUnits.toFixed(3)),
    jainFairnessIndex,
    imbalanceRatio,
    maxShareDeviation: Number(maxShareDeviation.toFixed(4)),
    windowSeconds,
    perDeployment,
  };
}

export async function claimNextTriggerBalanced(
  db: AtaxWorkerBalancerDb,
  triggerId: string | null = null,
  options: AtaxWorkerBalanceOptions = {},
): Promise<AtaxWorkerBalanceClaim> {
  const result = (await db.rpc(
    'atax_work_trigger_claim_balanced_v1',
    {
      trigger_id_in: triggerId ?? null,
      preferred_region_in: options.preferredRegion ?? null,
      required_capabilities_in: options.requiredCapabilities ?? [],
      stale_after_seconds_in: options.staleAfterSeconds ?? DEFAULT_WORKER_STALE_AFTER_SECONDS,
    },
  )) as AtaxWorkerBalanceClaim | null;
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
  const durationMs =
    typeof options.durationMs === 'number' && Number.isFinite(options.durationMs) && options.durationMs >= 0
      ? Math.round(options.durationMs)
      : null;
  const usageUnits =
    typeof options.usageUnits === 'number' && Number.isFinite(options.usageUnits) && options.usageUnits >= 0
      ? options.usageUnits
      : 1;

  return (await db.rpc('atax_worker_usage_record_v1', {
    worker_id_in: workerId,
    trigger_id_in: options.triggerId ?? null,
    usage_units_in: usageUnits,
    duration_ms_in: durationMs,
    metadata_in: options.metadata ?? {},
  })) as Record<string, unknown>;
}

export async function resetWorkerUsageWindow(
  db: AtaxWorkerBalancerDb,
  workerId: string,
  windowSeconds = DEFAULT_USAGE_WINDOW_SECONDS,
): Promise<Record<string, unknown>> {
  return (await db.rpc('atax_worker_usage_window_reset_v1', {
    worker_id_in: workerId,
    window_seconds_in: windowSeconds,
  })) as Record<string, unknown>;
}
