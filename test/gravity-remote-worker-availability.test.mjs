import test from 'node:test';
import assert from 'node:assert/strict';
import {
  isRemoteWorkerOnline,
  normalizeRemoteWorkerToGravityDescriptor,
} from '../tools/atax-mcp/gravity-remote-compute-pool.mjs';

test('isRemoteWorkerOnline rejects offline/stale worker even when status is idle', () => {
  const staleAndroid = {
    worker_id: 'SO-51C-android-arm64-v8a',
    platform: 'android',
    status: 'idle',
    online: false,
    connection_state: 'stale',
    execution_state: 'available',
  };
  assert.equal(isRemoteWorkerOnline(staleAndroid), false);
});

test('isRemoteWorkerOnline rejects stale heartbeat even if online is true', () => {
  const now = Date.parse('2026-12-24T12:00:00Z');
  const staleHbWorker = {
    worker_id: 'android-stale-hb',
    platform: 'android',
    status: 'idle',
    online: true,
    heartbeat_age_seconds: 600,
  };
  assert.equal(isRemoteWorkerOnline(staleHbWorker, now, 120_000), false);
});

test('isRemoteWorkerOnline rejects suspended/misconfigured/restricted availability states', () => {
  for (const availabilityState of ['offline', 'disabled', 'suspended', 'misconfigured', 'restricted']) {
    assert.equal(
      isRemoteWorkerOnline({
        worker_id: `worker-${availabilityState}`,
        platform: 'android',
        status: 'idle',
        online: true,
        availabilityState,
        heartbeat_age_seconds: 5,
      }),
      false,
      `Expected ${availabilityState} to be treated as offline`,
    );
  }
});

test('isRemoteWorkerOnline rejects idle-only record without online or fresh heartbeat', () => {
  assert.equal(
    isRemoteWorkerOnline({
      worker_id: 'orphan-idle',
      status: 'idle',
    }),
    false,
  );
});

test('normalizeRemoteWorkerToGravityDescriptor gates ci_cd/non_repo_ci off mobile workers', () => {
  const now = Date.parse('2026-12-24T12:00:00Z');
  const androidDesc = normalizeRemoteWorkerToGravityDescriptor(
    {
      worker_id: 'pixel-9-android',
      platform: 'android',
      arch: 'arm64-v8a',
      status: 'idle',
      online: true,
      heartbeat_age_seconds: 10,
      availabilityState: 'ready',
      protocolVersions: ['atax-workflow-execution-v1'],
      capabilities: ['android_automation'],
    },
    { nowMs: now },
  );

  assert.equal(androidDesc.enabled, true);
  assert.ok(androidDesc.capabilities.includes('workflow_chunk'));
  assert.ok(androidDesc.capabilities.includes('android'));
  assert.equal(androidDesc.capabilities.includes('ci_cd'), false);
  assert.equal(androidDesc.capabilities.includes('non_repo_ci'), false);
  assert.equal(androidDesc.capabilities.includes('compute'), false);

  const linuxDesc = normalizeRemoteWorkerToGravityDescriptor(
    {
      worker_id: 'linux-hunter',
      platform: 'linux',
      arch: 'x64',
      status: 'idle',
      online: true,
      heartbeat_age_seconds: 10,
      protocolVersions: ['atax-workflow-execution-v1'],
    },
    { nowMs: now },
  );
  assert.equal(linuxDesc.enabled, true);
  assert.ok(linuxDesc.capabilities.includes('ci_cd'));
  assert.ok(linuxDesc.capabilities.includes('non_repo_ci'));
  assert.ok(linuxDesc.capabilities.includes('compute'));
});

test('normalizeRemoteWorkerToGravityDescriptor marks offline worker executionState as offline', () => {
  const desc = normalizeRemoteWorkerToGravityDescriptor({
    worker_id: 'offline-phone',
    platform: 'android',
    status: 'idle',
    online: false,
    connection_state: 'stale',
    execution_state: 'available',
  });
  assert.equal(desc.enabled, false);
  assert.equal(desc.metadata.online, false);
  assert.equal(desc.metadata.executionState, 'offline');
});
