import test from 'node:test';
import assert from 'node:assert/strict';
import type { StickyNoteItem } from '../types/substrate';
import { mergeStickyNotesForSync } from './stickyNoteSync';

function makeNote(id: string, text: string): StickyNoteItem {
  return {
    id,
    scopeKey: 'master:screensaver',
    name: '',
    text,
    color: 'rgba(255,255,255,0.08)',
    x: 100,
    y: 120,
    width: 228,
    height: 140,
    noteType: 'context',
  };
}

test('mergeStickyNotesForSync trusts server list when local state is clean', () => {
  const local = [makeNote('a', 'old'), makeNote('deleted-remote', 'gone')];
  const server = [makeNote('a', 'updated'), makeNote('b', 'from-server')];
  const merged = mergeStickyNotesForSync(local, server, { localIsDirty: false });
  assert.deepEqual(
    merged.map((n) => [n.id, n.text]),
    [
      ['a', 'updated'],
      ['b', 'from-server'],
    ],
  );
});

test('mergeStickyNotesForSync preserves unsynced local notes and honors deletions when dirty', () => {
  const local = [makeNote('local-new', 'just typed'), makeNote('a', 'edited-local')];
  const server = [
    makeNote('a', 'stale-server'),
    makeNote('b', 'remote-note'),
    makeNote('removed', 'should-not-resurrect'),
  ];
  const merged = mergeStickyNotesForSync(local, server, {
    localIsDirty: true,
    deletedIds: ['removed'],
  });
  assert.deepEqual(
    merged.map((n) => [n.id, n.text]),
    [
      ['local-new', 'just typed'],
      ['a', 'edited-local'],
      ['b', 'remote-note'],
    ],
  );
});
