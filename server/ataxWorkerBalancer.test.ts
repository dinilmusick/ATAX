import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  buildWorkerRuntimeHeartbeatMetadata,
  claimNextTriggerBalanced,
  computeFleetBalanceSummary,
  computeWorkerBalanceScore,
  DEFAULT_WORKER_STALE_AFTER_SECONDS,
  recordWorkerUsage,
  resetWorkerUsageWindow,
  type AtaxWorkerBalancerDb,
} from './ataxWorkerBalancer.ts';
import { createAtaxWorkTriggerService } from './ataxWorkTriggers.ts';
import { CONTROL_PLANE_RPC_ALLOWLIST } from '../tools/atax-mcp/data-api-ledger.mjs';

interface SimulatedWorker {
  worker_id: string;
  app_url: string;
  status: 'active' | 'draining' | 'disabled' | 'stale';
  max_concurrency: number;
  dispatch_weight: number;
  active_invocations: number;
  invocation_count: number;
  usage_window_invocations: number;
  usage_window_units: number;
  usage_window_started_at: number;
  last_heartbeat_at: number;
  last_assignment_at: number | null;
  last_used_at: number | null;
  metadata: Record<string, unknown>;
}

interface SimulatedTrigger {
  trigger_id: string;
  status: 'queued' | 'claimed' | 'running' | 'completed' | 'failed';
  priority: number;
  claimed_worker_id: string | null;
  attempt_count: number;
}

/**
 * In-memory deterministic replica of the canonical PostgreSQL RPCs in
 * `20261210170000_worker_usage_balancing.sql` for multi-worker integration testing.
 */
function createSimulatedBalancerDb(initialWorkers: SimulatedWorker[], initialTriggers: SimulatedTrigger[]) {
  const workers = new Map(initialWorkers.map((w) => [w.worker_id, { ...w, metadata: { ...w.metadata } }]));
  const triggers = new Map(initialTriggers.map((t) => [t.trigger_id, { ...t }]));
  let clockMs = Date.parse('2026-12-10T12:00:00.000Z');

  const db: AtaxWorkerBalancerDb = {
    async rpc<T = unknown>(name: string, args: Record<string, unknown> = {}): Promise<T> {
      if (name === 'atax_work_trigger_claim_balanced_v1') {
        const staleSecs = Math.max(15, Number(args.stale_after_seconds_in ?? DEFAULT_WORKER_STALE_AFTER_SECONDS));
        for (const w of workers.values()) {
          if (w.status === 'active' && clockMs - w.last_heartbeat_at >= staleSecs * 1000) {
            w.status = 'stale';
          }
          if ((w.status === 'active' || w.status === 'draining') && clockMs - w.usage_window_started_at > 86400_000) {
            w.usage_window_started_at = clockMs;
            w.usage_window_invocations = 0;
            w.usage_window_units = 0;
          }
        }

        const triggerId = args.trigger_id_in ? String(args.trigger_id_in) : null;
        const trigger = triggerId
          ? triggers.get(triggerId)
          : Array.from(triggers.values())
              .filter((t) => t.status === 'queued')
              .sort((a, b) => b.priority - a.priority || a.trigger_id.localeCompare(b.trigger_id))[0];

        if (!trigger || trigger.status !== 'queued') {
          return { claimed: false, reason: 'trigger_unavailable' } as T;
        }

        const preferredRegion = args.preferred_region_in ? String(args.preferred_region_in).trim() : '';
        const requiredCaps = Array.isArray(args.required_capabilities_in)
          ? args.required_capabilities_in.map(String)
          : [];

        const candidates = Array.from(workers.values()).filter((w) => {
          if (w.status !== 'active') return false;
          if (clockMs - w.last_heartbeat_at >= staleSecs * 1000) return false;
          if (w.active_invocations >= w.max_concurrency) return false;
          if (preferredRegion && String(w.metadata.region || '') !== preferredRegion) return false;
          if (requiredCaps.length > 0) {
            const caps = Array.isArray(w.metadata.capabilities) ? new Set(w.metadata.capabilities.map(String)) : new Set();
            if (!requiredCaps.every((c) => caps.has(c))) return false;
          }
          return true;
        });

        if (candidates.length === 0) {
          return { claimed: false, reason: 'no_eligible_worker' } as T;
        }

        candidates.sort((a, b) => {
          const sa = computeWorkerBalanceScore({
            usageWindowInvocations: a.usage_window_invocations,
            usageWindowUnits: a.usage_window_units,
            activeInvocations: a.active_invocations,
            dispatchWeight: a.dispatch_weight,
            maxConcurrency: a.max_concurrency,
          });
          const sb = computeWorkerBalanceScore({
            usageWindowInvocations: b.usage_window_invocations,
            usageWindowUnits: b.usage_window_units,
            activeInvocations: b.active_invocations,
            dispatchWeight: b.dispatch_weight,
            maxConcurrency: b.max_concurrency,
          });
          if (sa !== sb) return sa - sb;
          const aa = a.last_assignment_at ?? -Infinity;
          const ba = b.last_assignment_at ?? -Infinity;
          if (aa !== ba) return aa - ba;
          return a.worker_id.localeCompare(b.worker_id);
        });

        const chosen = candidates[0];
        trigger.status = 'claimed';
        trigger.claimed_worker_id = chosen.worker_id;
        trigger.attempt_count += 1;

        chosen.active_invocations += 1;
        chosen.invocation_count += 1;
        chosen.usage_window_invocations += 1;
        chosen.last_assignment_at = clockMs;
        chosen.last_used_at = clockMs;
        clockMs += 10;

        const workerScore = computeWorkerBalanceScore({
          usageWindowInvocations: chosen.usage_window_invocations,
          usageWindowUnits: chosen.usage_window_units,
          activeInvocations: chosen.active_invocations,
          dispatchWeight: chosen.dispatch_weight,
          maxConcurrency: chosen.max_concurrency,
        });

        return {
          claimed: true,
          trigger: { ...trigger },
          worker: { ...chosen },
          worker_score: workerScore,
          balancing_window_seconds: 86400,
        } as T;
      }

      if (name === 'atax_work_trigger_finish_v1') {
        const trigger = triggers.get(String(args.trigger_id_in));
        const worker = workers.get(String(args.worker_id_in));
        if (!trigger || !worker || trigger.claimed_worker_id !== worker.worker_id) {
          throw new Error('Trigger is not owned by worker');
        }
        trigger.status = args.success_in ? 'completed' : 'failed';
        worker.active_invocations = Math.max(0, worker.active_invocations - 1);
        return { ...trigger } as T;
      }

      if (name === 'atax_worker_usage_record_v1') {
        const worker = workers.get(String(args.worker_id_in));
        if (!worker) throw new Error('Worker not found');
        const units = Math.max(0, Number(args.usage_units_in ?? 1));
        worker.usage_window_units += units;
        worker.metadata = {
          ...worker.metadata,
          ...(args.metadata_in as Record<string, unknown>),
          last_duration_ms: args.duration_ms_in ?? null,
          observed_executions: Number(worker.metadata.observed_executions || 0) + 1,
        };
        return { ...worker } as T;
      }

      if (name === 'atax_worker_heartbeat_v1') {
        const worker = workers.get(String(args.worker_id_in));
        if (!worker || worker.status === 'disabled') throw new Error('Worker not found or disabled');
        worker.last_heartbeat_at = clockMs;
        if (worker.status === 'stale') worker.status = 'active';
        if (typeof args.active_invocations_in === 'number') {
          worker.active_invocations = Math.max(0, args.active_invocations_in);
        }
        return { ...worker } as T;
      }

      throw new Error(`Unexpected RPC: ${name}`);
    },
  };

  return {
    db,
    workers,
    triggers,
    advanceTimeMs: (deltaMs: number) => {
      clockMs += deltaMs;
    },
    nowMs: () => clockMs,
  };
}

test('balanced claim uses canonical atomic selector RPC with 5h default stale threshold', async () => {
  const calls: Array<{ name: string; args: Record<string, unknown> }> = [];
  const db: AtaxWorkerBalancerDb = {
    async rpc<T = unknown>(name: string, args: Record<string, unknown> = {}): Promise<T> {
      calls.push({ name, args });
      return {
        claimed: true,
        worker: { worker_id: 'worker-b', usage_window_invocations: 3 },
        worker_score: 1.5,
      } as T;
    },
  };

  const result = await claimNextTriggerBalanced(db, 'trigger-1', {
    preferredRegion: 'bom',
    requiredCapabilities: ['compute', 'typescript'],
  });

  assert.equal(result.claimed, true);
  assert.equal(result.worker?.worker_id, 'worker-b');
  assert.equal(calls[0].name, 'atax_work_trigger_claim_balanced_v1');
  assert.deepEqual(calls[0].args, {
    trigger_id_in: 'trigger-1',
    preferred_region_in: 'bom',
    required_capabilities_in: ['compute', 'typescript'],
    stale_after_seconds_in: DEFAULT_WORKER_STALE_AFTER_SECONDS,
  });
});

test('usage record passes normalized work units and duration without inventing provider cost', async () => {
  const calls: Array<{ name: string; args: Record<string, unknown> }> = [];
  const db: AtaxWorkerBalancerDb = {
    async rpc<T = unknown>(name: string, args: Record<string, unknown> = {}): Promise<T> {
      calls.push({ name, args });
      return { worker_id: 'worker-a', usage_window_units: 2.5 } as T;
    },
  };

  await recordWorkerUsage(db, 'worker-a', {
    triggerId: 'trigger-1',
    usageUnits: 1.5,
    durationMs: 4200,
    metadata: { socketType: 'task' },
  });

  assert.equal(calls[0].name, 'atax_worker_usage_record_v1');
  assert.equal(calls[0].args.usage_units_in, 1.5);
  assert.equal(calls[0].args.duration_ms_in, 4200);
});

test('usage windows can be reset through the canonical RPC', async () => {
  const db: AtaxWorkerBalancerDb = {
    async rpc<T = unknown>(name: string, args: Record<string, unknown> = {}): Promise<T> {
      assert.equal(name, 'atax_worker_usage_window_reset_v1');
      assert.equal(args.window_seconds_in, 3600);
      return { worker_id: 'worker-a', usage_window_invocations: 0 } as T;
    },
  };

  const result = await resetWorkerUsageWindow(db, 'worker-a', 3600);
  assert.equal(result.usage_window_invocations, 0);
});

test('multi-worker proportional distribution matches worker capacity (max_concurrency * dispatch_weight)', async () => {
  const baseMs = Date.parse('2026-12-10T12:00:00.000Z');
  const triggers: SimulatedTrigger[] = Array.from({ length: 25 }, (_, idx) => ({
    trigger_id: `trig-${String(idx + 1).padStart(2, '0')}`,
    status: 'queued',
    priority: 1,
    claimed_worker_id: null,
    attempt_count: 0,
  }));

  // Small worker effective capacity = 1 * 1 = 1
  // Large worker effective capacity = 2 * 2 = 4 (ratio 1:4)
  const sim = createSimulatedBalancerDb(
    [
      {
        worker_id: 'worker-small',
        app_url: 'https://small.atax.workers.dev',
        status: 'active',
        max_concurrency: 1,
        dispatch_weight: 1,
        active_invocations: 0,
        invocation_count: 0,
        usage_window_invocations: 0,
        usage_window_units: 0,
        usage_window_started_at: baseMs,
        last_heartbeat_at: baseMs,
        last_assignment_at: null,
        last_used_at: null,
        metadata: { region: 'bom', capabilities: ['work-trigger', 'mcp'] },
      },
      {
        worker_id: 'worker-large',
        app_url: 'https://large.atax.workers.dev',
        status: 'active',
        max_concurrency: 2,
        dispatch_weight: 2,
        active_invocations: 0,
        invocation_count: 0,
        usage_window_invocations: 0,
        usage_window_units: 0,
        usage_window_started_at: baseMs,
        last_heartbeat_at: baseMs,
        last_assignment_at: null,
        last_used_at: null,
        metadata: { region: 'bom', capabilities: ['work-trigger', 'mcp'] },
      },
    ],
    triggers,
  );

  const service = createAtaxWorkTriggerService(sim.db);

  for (const t of triggers) {
    const claim = await service.claimBalanced(t.trigger_id);
    assert.equal(claim.claimed, true);
    const wid = String(claim.worker?.worker_id);
    await service.finish({ triggerId: t.trigger_id, workerId: wid, success: true });
    await service.recordUsage(wid, { triggerId: t.trigger_id, usageUnits: 1, durationMs: 250 });
  }

  const smallCount = sim.workers.get('worker-small')!.usage_window_invocations;
  const largeCount = sim.workers.get('worker-large')!.usage_window_invocations;
  assert.equal(smallCount + largeCount, 25);
  assert.equal(smallCount, 5);
  assert.equal(largeCount, 20);

  const summary = computeFleetBalanceSummary(
    Array.from(sim.workers.values()).map((w) => ({
      deploymentId: w.worker_id,
      status: w.status,
      eligible: true,
      activeInvocations: w.active_invocations,
      maxConcurrency: w.max_concurrency,
      dispatchWeight: w.dispatch_weight,
      usageWindowInvocations: w.usage_window_invocations,
      usageWindowUnits: w.usage_window_units,
    })),
  );
  assert.equal(summary.status, 'balanced');
  assert.equal(summary.jainFairnessIndex, 1);
  assert.equal(summary.imbalanceRatio, 1);
  assert.equal(summary.maxShareDeviation, 0);
});

test('capacity limits, capability/region filtering, concurrent claim races, draining, and stale recovery', async () => {
  const baseMs = Date.parse('2026-12-10T12:00:00.000Z');
  const sim = createSimulatedBalancerDb(
    [
      {
        worker_id: 'worker-eu-gpu',
        app_url: 'https://eu.atax.workers.dev',
        status: 'active',
        max_concurrency: 1,
        dispatch_weight: 1,
        active_invocations: 0,
        invocation_count: 0,
        usage_window_invocations: 0,
        usage_window_units: 0,
        usage_window_started_at: baseMs,
        last_heartbeat_at: baseMs,
        last_assignment_at: null,
        last_used_at: null,
        metadata: { region: 'fra', capabilities: ['work-trigger', 'workers-ai'] },
      },
      {
        worker_id: 'worker-in-draining',
        app_url: 'https://draining.atax.workers.dev',
        status: 'draining',
        max_concurrency: 4,
        dispatch_weight: 2,
        active_invocations: 0,
        invocation_count: 0,
        usage_window_invocations: 0,
        usage_window_units: 0,
        usage_window_started_at: baseMs,
        last_heartbeat_at: baseMs,
        last_assignment_at: null,
        last_used_at: null,
        metadata: { region: 'bom', capabilities: ['work-trigger', 'workers-ai'] },
      },
      {
        worker_id: 'worker-in-active',
        app_url: 'https://in.atax.workers.dev',
        status: 'active',
        max_concurrency: 1,
        dispatch_weight: 1,
        active_invocations: 0,
        invocation_count: 0,
        usage_window_invocations: 0,
        usage_window_units: 0,
        usage_window_started_at: baseMs,
        last_heartbeat_at: baseMs,
        last_assignment_at: null,
        last_used_at: null,
        metadata: { region: 'bom', capabilities: ['work-trigger'] },
      },
    ],
    [
      { trigger_id: 'trig-race', status: 'queued', priority: 10, claimed_worker_id: null, attempt_count: 0 },
      { trigger_id: 'trig-sat', status: 'queued', priority: 5, claimed_worker_id: null, attempt_count: 0 },
      { trigger_id: 'trig-recover', status: 'queued', priority: 1, claimed_worker_id: null, attempt_count: 0 },
    ],
  );

  // Concurrent claim race for the same trigger with capability requirement: only 1 winner
  const [raceA, raceB] = await Promise.all([
    claimNextTriggerBalanced(sim.db, 'trig-race', { requiredCapabilities: ['workers-ai'] }),
    claimNextTriggerBalanced(sim.db, 'trig-race', { requiredCapabilities: ['workers-ai'] }),
  ]);
  const winners = [raceA, raceB].filter((r) => r.claimed);
  const losers = [raceA, raceB].filter((r) => !r.claimed);
  assert.equal(winners.length, 1);
  assert.equal(losers.length, 1);
  assert.equal(winners[0].worker?.worker_id, 'worker-eu-gpu');
  assert.equal(losers[0].reason, 'trigger_unavailable');

  // worker-eu-gpu is now at max_concurrency (1/1), so another workers-ai claim finds no eligible worker
  // (worker-in-draining is excluded because status === 'draining')
  const saturated = await claimNextTriggerBalanced(sim.db, 'trig-sat', { requiredCapabilities: ['workers-ai'] });
  assert.equal(saturated.claimed, false);
  assert.equal(saturated.reason, 'no_eligible_worker');

  // Region filter selects worker-in-active (skipping worker-in-draining)
  const regionClaim = await claimNextTriggerBalanced(sim.db, 'trig-sat', { preferredRegion: 'bom' });
  assert.equal(regionClaim.claimed, true);
  assert.equal(regionClaim.worker?.worker_id, 'worker-in-active');

  // Finish both in-flight triggers
  await sim.db.rpc('atax_work_trigger_finish_v1', {
    trigger_id_in: 'trig-race',
    worker_id_in: 'worker-eu-gpu',
    success_in: true,
  });
  await sim.db.rpc('atax_work_trigger_finish_v1', {
    trigger_id_in: 'trig-sat',
    worker_id_in: 'worker-in-active',
    success_in: true,
  });

  // Advance clock past stale threshold (6h) -> both active workers become stale
  sim.advanceTimeMs(6 * 3600 * 1000);
  const staleAttempt = await claimNextTriggerBalanced(sim.db, 'trig-recover');
  assert.equal(staleAttempt.claimed, false);
  assert.equal(staleAttempt.reason, 'no_eligible_worker');
  assert.equal(sim.workers.get('worker-eu-gpu')!.status, 'stale');

  // Heartbeat recovers worker-eu-gpu from stale -> active
  await sim.db.rpc('atax_worker_heartbeat_v1', { worker_id_in: 'worker-eu-gpu', active_invocations_in: 0 });
  assert.equal(sim.workers.get('worker-eu-gpu')!.status, 'active');

  const recoveredClaim = await claimNextTriggerBalanced(sim.db, 'trig-recover');
  assert.equal(recoveredClaim.claimed, true);
  assert.equal(recoveredClaim.worker?.worker_id, 'worker-eu-gpu');
});

test('buildWorkerRuntimeHeartbeatMetadata derives real bindings without fabricating region or quotas', () => {
  const meta = buildWorkerRuntimeHeartbeatMetadata(
    {
      ATAX_SUPABASE_URL: 'https://vcaerawuwffziufvpbvw.supabase.co',
      ATAX_SUPABASE_SECRET_KEY: 'sb_secret_test',
      ATAX_WORKER_MAX_CONCURRENCY: '8',
      ATAX_WORKER_DISPATCH_WEIGHT: '2.5',
      ATAX_WORKER_CAPABILITIES: 'inference,code-exec',
      AI: { run: async () => ({}) },
      ASSETS: { fetch: async () => new Response() },
    },
    { appUrl: 'https://atax.example.workers.dev', cfColo: 'BOM' },
  );

  assert.equal(meta.max_concurrency, 8);
  assert.equal(meta.dispatch_weight, 2.5);
  assert.equal(meta.region, 'BOM');
  assert.ok(meta.capabilities.includes('work-trigger'));
  assert.ok(meta.capabilities.includes('supabase-data-api'));
  assert.ok(meta.capabilities.includes('workers-ai'));
  assert.ok(meta.capabilities.includes('static-assets'));
  assert.ok(meta.capabilities.includes('inference'));
  assert.ok(meta.capabilities.includes('code-exec'));

  // Without region env or cfColo, region is omitted (never fabricated)
  const minimal = buildWorkerRuntimeHeartbeatMetadata({}, { appUrl: 'https://minimal.workers.dev' });
  assert.equal(minimal.region, undefined);
  assert.equal(minimal.max_concurrency, 4);
  assert.equal(minimal.dispatch_weight, 1);
});

test('SQL migration and canonical RPC allowlist include all worker balancing RPCs with service_role grants', () => {
  const sql = readFileSync('supabase/migrations/20261210170000_worker_usage_balancing.sql', 'utf8');
  const requiredRpcs = [
    'atax_worker_usage_window_reset_v1',
    'atax_work_trigger_claim_balanced_v1',
    'atax_worker_usage_record_v1',
    'atax_worker_register_v1',
    'atax_worker_heartbeat_v1',
    'atax_worker_eligible_list_v1',
    'atax_work_trigger_dispatch_one_v1',
    'atax_work_trigger_claim_dispatch_v1',
  ];

  for (const rpc of requiredRpcs) {
    assert.ok(CONTROL_PLANE_RPC_ALLOWLIST.has(rpc), `Missing ${rpc} in CONTROL_PLANE_RPC_ALLOWLIST`);
    assert.match(sql, new RegExp(`create or replace function public\\.${rpc}\\b`, 'i'), `Missing DDL for ${rpc}`);
    assert.match(sql, new RegExp(`revoke all on function public\\.${rpc}\\([^)]*\\) from public, anon, authenticated;`, 'i'), `Missing revoke for ${rpc}`);
    assert.match(sql, new RegExp(`grant execute on function public\\.${rpc}\\([^)]*\\) to service_role;`, 'i'), `Missing grant for ${rpc}`);
  }
});
