import test from 'node:test';
import assert from 'node:assert/strict';
import { createWorkTriggerDispatcher } from './ataxWorkTriggerDispatcher';

test('chooses one active worker and prefers lower utilization', () => {
  const dispatcher = createWorkTriggerDispatcher();
  const selected = dispatcher.chooseWorker(
    [
      {
        worker_id: 'worker-a',
        app_url: 'https://a.example',
        status: 'active',
        registered_at: '',
        last_heartbeat_at: new Date().toISOString(),
        last_used_at: new Date().toISOString(),
        active_invocations: 4,
        invocation_count: 10,
        metadata: {},
      },
      {
        worker_id: 'worker-b',
        app_url: 'https://b.example',
        status: 'active',
        registered_at: '',
        last_heartbeat_at: new Date().toISOString(),
        last_used_at: null,
        active_invocations: 0,
        invocation_count: 2,
        metadata: {},
      },
    ],
    { priority: 1, workSocketType: 'task', workSocketId: 'task-1' },
  );

  assert.equal(selected?.worker.worker_id, 'worker-b');
});

test('never selects disabled workers', () => {
  const dispatcher = createWorkTriggerDispatcher();
  const selected = dispatcher.chooseWorker(
    [{
      worker_id: 'worker-a',
      app_url: 'https://a.example',
      status: 'disabled',
      registered_at: '',
      last_heartbeat_at: new Date().toISOString(),
      last_used_at: null,
      active_invocations: 0,
      invocation_count: 0,
      metadata: {},
    }],
    { priority: 0, workSocketType: null, workSocketId: null },
  );

  assert.equal(selected, null);
});
