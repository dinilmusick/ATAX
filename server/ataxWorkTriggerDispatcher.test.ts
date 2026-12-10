import test from 'node:test';
import assert from 'node:assert/strict';
import { createWorkTriggerDispatcher } from './ataxWorkTriggerDispatcher.ts';

test('chooses one active worker and prefers lower proportional utilization', () => {
  const dispatcher = createWorkTriggerDispatcher();
  const nowIso = new Date().toISOString();
  const selected = dispatcher.chooseWorker(
    [
      {
        worker_id: 'worker-a',
        app_url: 'https://a.example',
        status: 'active',
        registered_at: nowIso,
        last_heartbeat_at: nowIso,
        last_used_at: nowIso,
        active_invocations: 4,
        invocation_count: 10,
        max_concurrency: 8,
        dispatch_weight: 1,
        usage_window_invocations: 10,
        metadata: {},
      },
      {
        worker_id: 'worker-b',
        app_url: 'https://b.example',
        status: 'active',
        registered_at: nowIso,
        last_heartbeat_at: nowIso,
        last_used_at: null,
        active_invocations: 0,
        invocation_count: 2,
        max_concurrency: 4,
        dispatch_weight: 1,
        usage_window_invocations: 2,
        metadata: {},
      },
    ],
    { priority: 1, workSocketType: 'task', workSocketId: 'task-1' },
  );

  assert.equal(selected?.worker.worker_id, 'worker-b');
});

test('never selects disabled, draining, saturated, or stale workers', () => {
  const dispatcher = createWorkTriggerDispatcher();
  const nowMs = Date.parse('2026-12-10T12:00:00.000Z');
  const freshIso = new Date(nowMs - 60_000).toISOString();
  const staleIso = new Date(nowMs - 20_000 * 1000).toISOString();

  const selected = dispatcher.chooseWorker(
    [
      {
        worker_id: 'worker-disabled',
        app_url: 'https://a.example',
        status: 'disabled',
        registered_at: freshIso,
        last_heartbeat_at: freshIso,
        last_used_at: null,
        active_invocations: 0,
        invocation_count: 0,
        max_concurrency: 4,
        metadata: {},
      },
      {
        worker_id: 'worker-draining',
        app_url: 'https://b.example',
        status: 'draining',
        registered_at: freshIso,
        last_heartbeat_at: freshIso,
        last_used_at: null,
        active_invocations: 0,
        invocation_count: 0,
        max_concurrency: 4,
        metadata: {},
      },
      {
        worker_id: 'worker-saturated',
        app_url: 'https://c.example',
        status: 'active',
        registered_at: freshIso,
        last_heartbeat_at: freshIso,
        last_used_at: null,
        active_invocations: 2,
        invocation_count: 2,
        max_concurrency: 2,
        metadata: {},
      },
      {
        worker_id: 'worker-stale',
        app_url: 'https://d.example',
        status: 'active',
        registered_at: staleIso,
        last_heartbeat_at: staleIso,
        last_used_at: null,
        active_invocations: 0,
        invocation_count: 0,
        max_concurrency: 4,
        metadata: {},
      },
    ],
    { priority: 0, workSocketType: null, workSocketId: null, nowMs },
  );

  assert.equal(selected, null);
});

test('filters by preferredRegion and requiredCapabilities and respects higher dispatch_weight', () => {
  const dispatcher = createWorkTriggerDispatcher();
  const nowMs = Date.parse('2026-12-10T12:00:00.000Z');
  const freshIso = new Date(nowMs - 30_000).toISOString();

  const selected = dispatcher.chooseWorker(
    [
      {
        worker_id: 'worker-wrong-region',
        app_url: 'https://us.example',
        status: 'active',
        registered_at: freshIso,
        last_heartbeat_at: freshIso,
        last_used_at: null,
        active_invocations: 0,
        invocation_count: 0,
        max_concurrency: 8,
        dispatch_weight: 4,
        usage_window_invocations: 0,
        metadata: { region: 'iad', capabilities: ['work-trigger', 'workers-ai'] },
      },
      {
        worker_id: 'worker-bom-light',
        app_url: 'https://bom1.example',
        status: 'active',
        registered_at: freshIso,
        last_heartbeat_at: freshIso,
        last_used_at: null,
        active_invocations: 0,
        invocation_count: 4,
        max_concurrency: 2,
        dispatch_weight: 1,
        usage_window_invocations: 4,
        metadata: { region: 'bom', capabilities: ['work-trigger', 'workers-ai'] },
      },
      {
        worker_id: 'worker-bom-heavy',
        app_url: 'https://bom2.example',
        status: 'active',
        registered_at: freshIso,
        last_heartbeat_at: freshIso,
        last_used_at: null,
        active_invocations: 0,
        invocation_count: 6,
        max_concurrency: 4,
        dispatch_weight: 2,
        usage_window_invocations: 6,
        metadata: { region: 'bom', capabilities: ['work-trigger', 'workers-ai'] },
      },
    ],
    {
      priority: 1,
      workSocketType: 'task',
      workSocketId: 'task-99',
      preferredRegion: 'bom',
      requiredCapabilities: ['workers-ai'],
      nowMs,
    },
  );

  // worker-bom-light score = 4 / (1*2) = 2.0; worker-bom-heavy score = 6 / (2*4) = 0.75
  assert.equal(selected?.worker.worker_id, 'worker-bom-heavy');
});
