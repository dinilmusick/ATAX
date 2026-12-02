import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, statSync } from 'node:fs';
import { resolve } from 'node:path';
import type { WorkSocketTaskRecord, WorkSocketWorkerRecord } from '../types/substrate';
import {
  DEFAULT_NODE_SPRITE_ICONS,
  SPRITE_ICON_PACKS,
  getSpriteIconPack,
  getSpriteRenderSpec,
  getWorkSocketTileKey,
  getWorkerTileKey,
  isSpriteStateAnimated,
  resolveNodeSpriteIconId,
  resolveNodeSpriteState,
  resolveWorkSocketTaskRole,
  resolveWorkSocketTileSpriteState,
  resolveWorkerTileSpriteState,
} from './spriteIcons';

test('every starter sprite pack defines valid 4-row atlas metadata and exists in public/assets/sprites', () => {
  assert.ok(SPRITE_ICON_PACKS.length >= 14);
  for (const pack of SPRITE_ICON_PACKS) {
    assert.ok(pack.cols >= 2, `${pack.id} must have >= 2 columns`);
    assert.equal(pack.rows, 4, `${pack.id} must have 4 rows`);
    assert.equal(pack.frameSize, 64);
    assert.deepEqual(pack.rowsByState, {
      idle: 0,
      active: 1,
      finished: 2,
      blocked: 3,
    });
    assert.ok(pack.sheetUrl.startsWith('/assets/sprites/'));
    const diskPath = resolve(process.cwd(), 'public', pack.sheetUrl.replace(/^\/+/, ''));
    assert.equal(existsSync(diskPath), true, `Missing sprite sheet file: ${diskPath}`);
    assert.ok(statSync(diskPath).size > 200, `Sprite sheet looks empty: ${diskPath}`);
  }
});

test('only the active semantic state is animated', () => {
  assert.equal(isSpriteStateAnimated('active'), true);
  assert.equal(isSpriteStateAnimated('idle'), false);
  assert.equal(isSpriteStateAnimated('finished'), false);
  assert.equal(isSpriteStateAnimated('blocked'), false);

  for (const state of ['idle', 'active', 'finished', 'blocked'] as const) {
    const spec = getSpriteRenderSpec('agent-bot', state, 48);
    assert.equal(spec.animated, state === 'active');
    assert.equal(spec.row, state === 'idle' ? 0 : state === 'active' ? 1 : state === 'finished' ? 2 : 3);
    assert.equal(spec.backgroundSize, '192px 192px');
  }
});

test('resolveNodeSpriteState distinguishes idle, active, finished, and blocked states accurately', () => {
  // Active running agent/human claims animate
  assert.equal(
    resolveNodeSpriteState({ status: 'running', activityState: 'agent_active', leaseState: 'lease_valid' }),
    'active'
  );
  assert.equal(
    resolveNodeSpriteState({ status: 'active', activityState: 'human_active' }),
    'active'
  );
  assert.equal(
    resolveNodeSpriteState({ status: 'active', activityState: 'both_active' }),
    'active'
  );

  // Vision or Goal marked active in catalog but with NO running agent (activityState: 'idle') stays idle
  assert.equal(
    resolveNodeSpriteState({ status: 'active', activityState: 'idle' }),
    'idle'
  );

  // Completed entities always show finished static state even if lease metadata is stale
  assert.equal(
    resolveNodeSpriteState({ status: 'completed', activityState: 'idle', leaseState: 'lease_expired' }),
    'finished'
  );
  assert.equal(
    resolveNodeSpriteState({ status: 'completed', activityState: 'blocked_error', leaseState: 'lease_expired' }),
    'finished'
  );

  // Blocked, expired non-completed lease, errors, and disabled workers map to blocked
  assert.equal(
    resolveNodeSpriteState({ status: 'blocked', activityState: 'blocked_error' }),
    'blocked'
  );
  assert.equal(
    resolveNodeSpriteState({ status: 'running', activityState: 'idle', leaseState: 'lease_expired' }),
    'blocked'
  );
  assert.equal(
    resolveNodeSpriteState({ status: 'queued', blocker: 'Missing repo token' }),
    'blocked'
  );
  assert.equal(resolveNodeSpriteState({ evalStatus: 'pass' }), 'finished');
  assert.equal(resolveNodeSpriteState({ evalStatus: 'fail' }), 'blocked');
  assert.equal(resolveNodeSpriteState({ evalStatus: 'pending', isActive: true }), 'active');
  assert.equal(resolveNodeSpriteState({ lastError: 'ReferenceError' }), 'blocked');

  // Nodes without explicit activityState use status/lease
  assert.equal(resolveNodeSpriteState({ status: 'active' }), 'active');
  assert.equal(resolveNodeSpriteState({ status: 'running', leaseState: 'no_claim' }), 'idle');
  assert.equal(resolveNodeSpriteState({ status: 'queued' }), 'idle');
});

test('WorkSocket task and worker tile state resolvers map stateful tiles correctly', () => {
  const baseTask: WorkSocketTaskRecord = {
    id: 'task-1',
    taskKey: 'TSK-1',
    goalId: null,
    goalKey: null,
    goalName: null,
    systemKey: null,
    parentTaskId: null,
    name: 'Build atlas renderer',
    description: '',
    status: 'running',
    executionActorType: 'agent',
    activityState: 'agent_active',
    executionModel: 'bounded-v2',
    taskRole: 'execution',
    loopScriptStatus: 'ready',
    verificationStatus: 'not_started',
    requiredCapabilities: [],
    occupancy: {
      leaseState: 'lease_valid',
      agentDisplayLabel: 'agent-1',
      claimedAt: null,
      heartbeatAt: null,
      claimExpiresAt: null,
      currentStep: null,
      blocker: null,
    },
    budget: null,
    authority: null,
    nextContextOffset: 0,
    childCount: 0,
    predicates: [],
    events: [],
    updatedAt: null,
  };

  assert.equal(resolveWorkSocketTileSpriteState(baseTask), 'active');
  assert.equal(resolveWorkSocketTaskRole(baseTask), 'worksocket_agent_task');

  assert.equal(
    resolveWorkSocketTileSpriteState({
      ...baseTask,
      status: 'completed',
      activityState: 'idle',
      occupancy: { ...baseTask.occupancy, leaseState: 'lease_expired' },
    }),
    'finished'
  );

  assert.equal(
    resolveWorkSocketTileSpriteState({
      ...baseTask,
      status: 'blocked',
      activityState: 'blocked_error',
      occupancy: { ...baseTask.occupancy, leaseState: 'no_claim', blocker: 'Fence lost' },
    }),
    'blocked'
  );

  assert.equal(
    resolveWorkSocketTaskRole({ taskRole: 'human_review', executionActorType: 'human', childCount: 0 }),
    'worksocket_human_task'
  );
  assert.equal(
    resolveWorkSocketTaskRole({ taskRole: 'coordinator', executionActorType: 'agent', childCount: 2 }),
    'worksocket_coord_task'
  );

  const workerBase: WorkSocketWorkerRecord = {
    label: 'w1',
    name: 'Worker 1',
    role: 'executor',
    enabled: true,
    capabilities: [],
    lastSeenAt: null,
    expiresAt: null,
    source: 'agent_registry',
  };
  assert.equal(resolveWorkerTileSpriteState(workerBase), 'idle');
  assert.equal(resolveWorkerTileSpriteState({ ...workerBase, enabled: false }), 'blocked');
  assert.equal(
    resolveWorkerTileSpriteState({
      ...workerBase,
      source: 'socket_invocation',
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
    }),
    'active'
  );
  assert.equal(
    resolveWorkerTileSpriteState({
      ...workerBase,
      source: 'socket_invocation',
      expiresAt: new Date(Date.now() - 60_000).toISOString(),
    }),
    'blocked'
  );
});

test('icon preference resolution respects node/tile override -> type default -> built-in default', () => {
  const tileId = getWorkSocketTileKey('task-1');
  const workerId = getWorkerTileKey('worker-key-1');
  const prefs = {
    byType: {
      ...DEFAULT_NODE_SPRITE_ICONS,
      vision: 'starship-craft',
    },
    byNodeId: {
      [tileId]: 'flame-forge',
      [workerId]: 'wing-drone',
      'invalid-node': 'nonexistent-pack',
    },
  };

  assert.equal(resolveNodeSpriteIconId(prefs, 'worksocket_agent_task', tileId), 'flame-forge');
  assert.equal(resolveNodeSpriteIconId(prefs, 'worksocket_worker', workerId), 'wing-drone');
  assert.equal(resolveNodeSpriteIconId(prefs, 'vision', 'v-other'), 'starship-craft');
  assert.equal(resolveNodeSpriteIconId(prefs, 'goal', 'invalid-node'), 'goal-flag');
  assert.equal(getSpriteIconPack('nonexistent-pack', 'eval_node').id, 'eval-shield');
});
