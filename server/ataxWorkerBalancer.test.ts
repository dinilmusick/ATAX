import test from 'node:test';
import assert from 'node:assert/strict';
import {
  claimNextTriggerBalanced,
  recordWorkerUsage,
  resetWorkerUsageWindow,
} from './ataxWorkerBalancer.ts';

test('balanced claim uses canonical atomic selector RPC', async () => {
  const calls: Array<{ name: string; args: Record<string, unknown> }> = [];
  const db = {
    rpc: async (name: string, args: Record<string, unknown>) => {
      calls.push({ name, args });
      return {
        claimed: true,
        worker: { worker_id: 'worker-b', usage_window_invocations: 3 },
        worker_score: 1.5,
      };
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
    stale_after_seconds_in: 90,
  });
});

test('usage record passes normalized work units without inventing provider cost', async () => {
  const calls: Array<{ name: string; args: Record<string, unknown> }> = [];
  const db = {
    rpc: async (name: string, args: Record<string, unknown>) => {
      calls.push({ name, args });
      return { worker_id: 'worker-a', usage_window_units: 2.5 };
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
  const db = {
    rpc: async (name: string, args: Record<string, unknown>) => {
      assert.equal(name, 'atax_worker_usage_window_reset_v1');
      assert.equal(args.window_seconds_in, 3600);
      return { worker_id: 'worker-a', usage_window_invocations: 0 };
    },
  };

  const result = await resetWorkerUsageWindow(db, 'worker-a', 3600);
  assert.equal(result.usage_window_invocations, 0);
});
