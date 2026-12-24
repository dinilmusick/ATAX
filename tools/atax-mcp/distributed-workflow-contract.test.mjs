import test from 'node:test';
import assert from 'node:assert/strict';

import {
  DISTRIBUTED_WORKFLOW_PROTOCOL,
  MAX_ENVELOPE_INPUT_BYTES,
  computeTargetPlacementScore,
  createExecutionEnvelope,
  createExecutionReceipt,
  normalizeExecutionTarget,
  selectExecutionPlacement,
  validateExecutionEnvelope,
  validateExecutionReceipt,
  validateFmrlInheritance,
} from '../../shared/distributed-workflow-contract.mjs';
import {
  createRecursiveEnvelope,
  spawnChildEnvelope,
} from './fmrl-recursive-envelope.mjs';

const NOW = Date.parse('2026-12-16T06:00:00.000Z');
const FRESH_HB = new Date(NOW - 10_000).toISOString();
const STALE_HB = new Date(NOW - 300_000).toISOString();

test('Fleet normalization: device targets normalize accurately and ATAX deployments are excluded from workflow execution', () => {
  const linux = normalizeExecutionTarget({
    worker_id: 'linux-box-1',
    platform: 'linux',
    arch: 'x64',
    status: 'idle',
    capabilities: ['git', 'node'],
    last_heartbeat_at: FRESH_HB,
    metadata: { maxConcurrency: 4 },
  }, { nowMs: NOW });
  assert.equal(linux.targetClass, 'remote_device');
  assert.equal(linux.online, true);
  assert.equal(linux.backgroundRestricted, false);
  assert.equal(linux.maxConcurrency, 4);

  const macos = normalizeExecutionTarget({
    worker_id: 'mac-mini-1',
    platform: 'macos',
    arch: 'arm64',
    status: 'idle',
    capabilities: ['swift', 'node'],
    last_heartbeat_at: FRESH_HB,
  }, { nowMs: NOW });
  assert.equal(macos.platform, 'darwin');
  assert.equal(macos.online, true);

  // Android suspended must NOT advertise as online/continuously available
  const androidSuspended = normalizeExecutionTarget({
    worker_id: 'pixel-9',
    platform: 'android',
    status: 'idle',
    last_heartbeat_at: FRESH_HB,
  }, { nowMs: NOW });
  assert.equal(androidSuspended.backgroundRestricted, true);
  assert.equal(androidSuspended.availabilityState, 'suspended');
  assert.equal(androidSuspended.online, false);

  // iOS in bg_task_bounded advertises 25s max execution window
  const iosBounded = normalizeExecutionTarget({
    worker_id: 'iphone-16',
    platform: 'ios',
    status: 'idle',
    last_heartbeat_at: FRESH_HB,
    metadata: { availabilityState: 'bg_task_bounded' },
  }, { nowMs: NOW });
  assert.equal(iosBounded.backgroundRestricted, true);
  assert.equal(iosBounded.online, true);
  assert.equal(iosBounded.maxExecutionSeconds, 25);

  // Peer ATAX deployment
  const deployment = normalizeExecutionTarget({
    worker_id: 'dep-tpe-1',
    app_url: 'https://atax.example.workers.dev',
    status: 'active',
    last_heartbeat_at: FRESH_HB,
    max_concurrency: 10,
  }, { nowMs: NOW });
  assert.equal(deployment, null, 'ATAX deployments are control-plane endpoints, not workflow workload targets');
});

test('Fleet placement: respects heartbeat freshness, capabilities, concurrency limits, owner authorization, and scoring', () => {
  const targets = [
    normalizeExecutionTarget({
      worker_id: 'stale-linux',
      platform: 'linux',
      status: 'idle',
      capabilities: ['node', 'python3'],
      last_heartbeat_at: STALE_HB,
      ownerSubject: 'owner-1',
    }, { nowMs: NOW }),
    normalizeExecutionTarget({
      worker_id: 'busy-linux',
      platform: 'linux',
      status: 'busy',
      capabilities: ['node', 'python3'],
      last_heartbeat_at: FRESH_HB,
      activeInvocations: 2,
      maxConcurrency: 2,
      ownerSubject: 'owner-1',
    }, { nowMs: NOW }),
    normalizeExecutionTarget({
      worker_id: 'other-owner-linux',
      platform: 'linux',
      status: 'idle',
      capabilities: ['node', 'python3'],
      last_heartbeat_at: FRESH_HB,
      ownerSubject: 'owner-2',
    }, { nowMs: NOW }),
    normalizeExecutionTarget({
      worker_id: 'loaded-linux',
      platform: 'linux',
      status: 'idle',
      capabilities: ['node', 'python3'],
      last_heartbeat_at: FRESH_HB,
      activeInvocations: 1,
      maxConcurrency: 4,
      usageWindowInvocations: 10,
      ownerSubject: 'owner-1',
    }, { nowMs: NOW }),
    normalizeExecutionTarget({
      worker_id: 'light-linux',
      platform: 'linux',
      status: 'idle',
      capabilities: ['node', 'python3'],
      last_heartbeat_at: FRESH_HB,
      activeInvocations: 0,
      maxConcurrency: 4,
      usageWindowInvocations: 1,
      ownerSubject: 'owner-1',
    }, { nowMs: NOW }),
  ];

  assert.ok(computeTargetPlacementScore(targets[4]) < computeTargetPlacementScore(targets[3]));

  const placed = selectExecutionPlacement({
    placement: { mode: 'remote_required', requiredCapabilities: ['python3'] },
    targets,
    ownerSubject: 'owner-1',
    nowMs: NOW,
  });
  assert.equal(placed.ok, true);
  assert.equal(placed.location, 'remote');
  assert.equal(placed.target.workerId, 'light-linux');

  // Verify rejected candidates captured exact reasons
  const staleRej = placed.rejectedCandidates.find((r) => r.workerId === 'stale-linux');
  assert.ok(staleRej.reasons.includes('heartbeat_stale'));
  const busyRej = placed.rejectedCandidates.find((r) => r.workerId === 'busy-linux');
  assert.ok(busyRej.reasons.some((r) => r.startsWith('concurrency_exhausted')));
  const ownerRej = placed.rejectedCandidates.find((r) => r.workerId === 'other-owner-linux');
  assert.ok(ownerRej.reasons.includes('owner_unauthorized'));

  // remote_required fails clearly when no capability matches
  const missingCap = selectExecutionPlacement({
    placement: { mode: 'remote_required', requiredCapabilities: ['cuda_gpu'] },
    targets,
    ownerSubject: 'owner-1',
    nowMs: NOW,
  });
  assert.equal(missingCap.ok, false);
  assert.equal(missingCap.code, 'NO_ELIGIBLE_REMOTE_TARGET');

  // remote_preferred falls back locally when no target matches
  const fallback = selectExecutionPlacement({
    placement: { mode: 'remote_preferred', requiredCapabilities: ['cuda_gpu'] },
    targets,
    ownerSubject: 'owner-1',
    nowMs: NOW,
  });
  assert.equal(fallback.ok, true);
  assert.equal(fallback.location, 'local');
  assert.equal(fallback.fallback, true);
});

test('Security: envelope & receipt enforce secret isolation, bounded inputs/outputs, Brain-dump guard, and artifact authorization', () => {
  // 1. Secret isolation in envelope
  const secretEnv = createExecutionEnvelope({
    workflowId: 'w_123456789012',
    runId: 'r_123456789012',
    nodeId: 'n1',
    target: { class: 'remote_device', workerId: 'linux-1' },
    inputs: { api_key: 'sk-supersecret12345678901234567890' },
    ownerSubject: 'owner-1',
    nowMs: NOW,
  });
  const secRes = validateExecutionEnvelope(secretEnv);
  assert.equal(secRes.valid, false);
  assert.ok(secRes.errors.some((e) => /credentials|secrets/i.test(e)));

  // 2. Full Brain dump rejected
  const brainDumpEnv = createExecutionEnvelope({
    workflowId: 'w_123456789012',
    runId: 'r_123456789012',
    nodeId: 'n1',
    target: { class: 'remote_device', workerId: 'linux-1' },
    inputs: { fullBrain: { nodes: [] } },
    ownerSubject: 'owner-1',
    nowMs: NOW,
  });
  const brainRes = validateExecutionEnvelope(brainDumpEnv);
  assert.equal(brainRes.valid, false);
  assert.ok(brainRes.errors.some((e) => /Brain dumps/i.test(e)));

  // 3. Oversized inline input rejected
  const hugeEnv = createExecutionEnvelope({
    workflowId: 'w_123456789012',
    runId: 'r_123456789012',
    nodeId: 'n1',
    target: { class: 'remote_device', workerId: 'linux-1' },
    inputs: { blob: 'x'.repeat(MAX_ENVELOPE_INPUT_BYTES + 1024) },
    ownerSubject: 'owner-1',
    nowMs: NOW,
  });
  const hugeRes = validateExecutionEnvelope(hugeEnv);
  assert.equal(hugeRes.valid, false);
  assert.ok(hugeRes.errors.some((e) => /exceed maximum limit/i.test(e)));

  // 4. Artifact authorization enforced
  const artifactEnv = createExecutionEnvelope({
    workflowId: 'w_123456789012',
    runId: 'r_123456789012',
    nodeId: 'n1',
    target: { class: 'remote_device', workerId: 'linux-1' },
    inputs: { refOnly: true },
    inputMode: 'artifact_ref',
    artifactRefs: [{ id: 'art_forbidden', owner: 'owner-2' }],
    ownerSubject: 'owner-1',
    nowMs: NOW,
  });
  const artRes = validateExecutionEnvelope(artifactEnv, {
    ownerSubject: 'owner-1',
    artifactAuthorizer: (ref, owner) => ref.owner === owner,
  });
  assert.equal(artRes.valid, false);
  assert.ok(artRes.errors.some((e) => /not authorized/i.test(e)));

  // 5. Receipt validation: worker mismatch, stale fence token, and secret redaction
  const validEnv = createExecutionEnvelope({
    workflowId: 'w_123456789012',
    runId: 'r_123456789012',
    nodeId: 'n1',
    target: { class: 'remote_device', workerId: 'linux-1' },
    fenceToken: 3,
    inputs: { text: 'hello' },
    ownerSubject: 'owner-1',
    nowMs: NOW,
  });
  const receipt = createExecutionReceipt({
    dispatchId: validEnv.dispatchId,
    workflowId: validEnv.workflowId,
    runId: validEnv.runId,
    nodeId: validEnv.nodeId,
    workerId: 'linux-1',
    status: 'succeeded',
    fenceToken: 2, // stale!
    output: { ok: true, token: ['ghp', '123456789012345678901234567890'].join('_') },
  });
  // createExecutionReceipt redacts secret fields automatically
  assert.equal(receipt.output.value.token, '[REDACTED]');

  const staleCheck = validateExecutionReceipt(receipt, {
    expectedEnvelope: validEnv,
    expectedWorkerId: 'linux-1',
    expectedFenceToken: 3,
  });
  assert.equal(staleCheck.valid, false);
  assert.ok(staleCheck.errors.some((e) => /Stale fence token/i.test(e)));
});

test('Security & FMRL v2.1: enforces maxDepth, cycle detection, budget monotonicity, and scarcity-tier non-escalation', () => {
  const parent = createRecursiveEnvelope({
    runId: 'r_root',
    maxDepth: 2,
    cycleGuard: ['wf_root'],
    budgetRemaining: 40,
    scarcityTierCap: 'tier_2_sandbox',
  });

  const child = spawnChildEnvelope(parent, {
    subtaskKey: 'wf_child',
    requestedTier: 'tier_4_local_worker', // attempt to escalate -> clamped to tier_2_sandbox
  });
  assert.equal(child.ok, true);
  assert.equal(child.envelope.scarcityTierCap, 'tier_2_sandbox');
  assert.equal(child.envelope.budgetRemaining, 20);
  assert.equal(validateFmrlInheritance(child.envelope, parent).valid, true);

  // Tampered child attempting budget inflation & tier escalation fails validation
  const tampered = {
    ...child.envelope,
    budgetRemaining: 80,
    scarcityTierCap: 'tier_4_local_worker',
  };
  const tamperedRes = validateFmrlInheritance(tampered, parent);
  assert.equal(tamperedRes.valid, false);
  assert.ok(tamperedRes.errors.some((e) => /budgetRemaining/i.test(e)));
  assert.ok(tamperedRes.errors.some((e) => /scarcityTierCap/i.test(e)));

  // Cycle detection
  const cycleAttempt = spawnChildEnvelope(child.envelope, { subtaskKey: 'wf_root' });
  assert.equal(cycleAttempt.ok, false);
  assert.equal(cycleAttempt.code, 'FMRL_CYCLE_DETECTED');

  // Depth limit
  const grandChild = spawnChildEnvelope(child.envelope, { subtaskKey: 'wf_grand' });
  assert.equal(grandChild.ok, true);
  const tooDeep = spawnChildEnvelope(grandChild.envelope, { subtaskKey: 'wf_too_deep' });
  assert.equal(tooDeep.ok, false);
  assert.equal(tooDeep.code, 'FMRL_MAX_DEPTH_REACHED');
});
