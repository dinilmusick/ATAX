import test from 'node:test';
import assert from 'node:assert/strict';
import { getStatusLedMeta } from './statusLed';

test('getStatusLedMeta maps active, completed, queued, and error statuses to distinct LED colors', () => {
  const active = getStatusLedMeta('active');
  assert.equal(active.color, '#10B981');
  assert.equal(active.label, 'active');

  const completed = getStatusLedMeta('completed');
  assert.equal(completed.color, '#34D399');

  const queued = getStatusLedMeta('queued');
  assert.equal(queued.color, '#F59E0B');

  const blocked = getStatusLedMeta('blocked');
  assert.equal(blocked.color, '#EF4444');

  const expiredLease = getStatusLedMeta('active', 'lease_expired');
  assert.equal(expiredLease.color, '#EF4444');
  assert.match(expiredLease.label, /lease expired/);

  const unknown = getStatusLedMeta('');
  assert.equal(unknown.color, '#94A3B8');
});
