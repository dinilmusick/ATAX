import test from 'node:test';
import assert from 'node:assert/strict';
import {
  WORKING_BRAIN_MAX_MOUNTS,
  WORKING_BRAIN_HARD_CONTEXT_BUDGET_CHARS,
  WorkingBrainSessionError,
  buildWorkingBrainSelectionMenu,
  assertWorkingBrainSelected,
  assertWorkingBrainSessionMatch,
  assertWorkingBrainMountLimit,
  boundWorkingBrainContextBudget,
  computeWorkingBrainCriticalPathDeadline,
  evaluateWorkingBrainLifecycle,
} from '../../shared/working-brain-session-contract.mjs';

test('selection menu is compact and offers explicit create-new path', () => {
  const menu = buildWorkingBrainSelectionMenu([{ id: 'wb-a', name: 'Audio', description: 'Music work', mounts: [{}, {}] }]);
  assert.equal(menu.selection_required, true);
  assert.equal(menu.options[0].id, 'wb-a');
  assert.equal(menu.options[0].mounted_brain_count, 2);
  assert.equal(menu.create_new.allowed, true);
});

test('context-bearing operation is blocked until a session selects a Brain', () => {
  assert.throws(
    () => assertWorkingBrainSelected({}),
    (error) => error instanceof WorkingBrainSessionError && error.code === 'WORKING_BRAIN_SELECTION_REQUIRED',
  );
});

test('client cannot override its selected Brain on an individual request', () => {
  assert.equal(assertWorkingBrainSessionMatch({ workingBrainId: 'wb-a' }, 'wb-a'), 'wb-a');
  assert.throws(
    () => assertWorkingBrainSessionMatch({ workingBrainId: 'wb-a' }, 'wb-b'),
    (error) => error.code === 'working_brain_session_mismatch',
  );
});

test('mount count has a hard ceiling and over-limit writes reject atomically', () => {
  assert.equal(WORKING_BRAIN_MAX_MOUNTS, 8);
  assert.equal(assertWorkingBrainMountLimit(new Array(8).fill({})).mounted_count, 8);
  assert.throws(
    () => assertWorkingBrainMountLimit(new Array(9).fill({})),
    (error) => error.code === 'working_brain_mount_limit_exceeded',
  );
  assert.throws(
    () => assertWorkingBrainMountLimit(new Array(9).fill({}), 99),
    (error) => error.code === 'working_brain_mount_limit_exceeded',
  );
});

test('Cortex budget cannot exceed Cloudflare-safe hard character ceiling', () => {
  const budget = boundWorkingBrainContextBudget(999999);
  assert.equal(budget.max_chars, WORKING_BRAIN_HARD_CONTEXT_BUDGET_CHARS);
  assert.equal(budget.clamped, true);
});

test('Brain deadline sums sequential Vision durations', () => {
  const result = computeWorkingBrainCriticalPathDeadline({
    startedAt: '2026-12-11T00:00:00.000Z',
    visions: [
      { id: 'a', durationMinutes: 30 },
      { id: 'b', parentId: 'a', durationMinutes: 45 },
      { id: 'c', parentId: 'b', durationMinutes: 15 },
    ],
  });
  assert.equal(result.critical_path_duration_ms, 90 * 60 * 1000);
  assert.deepEqual(result.path_vision_ids, ['a', 'b', 'c']);
  assert.equal(result.deadline_at, '2026-12-11T01:30:00.000Z');
});

test('parallel Vision branches use the longest path, not the sum of branches', () => {
  const result = computeWorkingBrainCriticalPathDeadline({
    startedAt: '2026-12-11T00:00:00.000Z',
    visions: [
      { id: 'root', durationMinutes: 10 },
      { id: 'short', parentId: 'root', durationMinutes: 20 },
      { id: 'long', parentId: 'root', durationMinutes: 50 },
    ],
  });
  assert.equal(result.critical_path_duration_ms, 60 * 60 * 1000);
  assert.deepEqual(result.path_vision_ids, ['root', 'long']);
});

test('unknown durations do not fabricate a Brain deadline', () => {
  const result = computeWorkingBrainCriticalPathDeadline({
    startedAt: '2026-12-11T00:00:00.000Z',
    visions: [{ id: 'a', durationMinutes: 10 }, { id: 'b', parentId: 'a' }],
  });
  assert.equal(result.deadline_at, null);
  assert.deepEqual(result.unknown_duration_vision_ids, ['b']);
});

test('Vision dependency cycles are rejected', () => {
  assert.throws(
    () => computeWorkingBrainCriticalPathDeadline({
      startedAt: '2026-12-11T00:00:00.000Z',
      visions: [{ id: 'a', parentId: 'b', durationMinutes: 10 }, { id: 'b', parentId: 'a', durationMinutes: 10 }],
    }),
    (error) => error.code === 'vision_dependency_cycle',
  );
});

test('unfinished Brain past deadline is prioritized, never promoted or discarded', () => {
  const state = evaluateWorkingBrainLifecycle({
    deadlineAt: '2026-12-11T01:00:00.000Z',
    allWorkComplete: false,
    nowMs: Date.parse('2026-12-11T02:00:00.000Z'),
  });
  assert.equal(state.status, 'overdue');
  assert.equal(state.prioritize_unfinished_work, true);
  assert.equal(state.eligible_for_promotion, false);
  assert.equal(state.eligible_for_discard, false);
});

test('completed Brain enters grace, then becomes discardable with 30-day history kept separately', () => {
  const first = evaluateWorkingBrainLifecycle({
    allWorkComplete: true,
    completedAt: '2026-12-11T00:00:00.000Z',
    nowMs: Date.parse('2026-12-11T00:30:00.000Z'),
    graceMs: 60 * 60 * 1000,
  });
  assert.equal(first.status, 'completed_retention');
  assert.equal(first.eligible_for_discard, false);
  const later = evaluateWorkingBrainLifecycle({
    allWorkComplete: true,
    completedAt: '2026-12-11T00:00:00.000Z',
    nowMs: Date.parse('2026-12-11T02:00:00.000Z'),
    graceMs: 60 * 60 * 1000,
  });
  assert.equal(later.status, 'completed_expired');
  assert.equal(later.eligible_for_discard, true);
  assert.equal(later.eligible_for_promotion, true);
});
