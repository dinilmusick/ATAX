import type { StickyNoteItem } from '../types/substrate';

/**
 * Pure merge helper used when reconciling locally cached sticky notes with the
 * server/Supabase visual-state snapshot.
 *
 * Strategy:
 * - If local state has no pending unsynced edits (`localIsDirty === false`), the
 *   server list is authoritative (so deletions or edits from another tab/session
 *   propagate cleanly).
 * - If local state has pending unsynced edits (`localIsDirty === true`), keep
 *   all local notes intact and append any server notes that do not conflict with
 *   a local ID or explicit local deletion ID.
 */
export function mergeStickyNotesForSync(
  localNotes: StickyNoteItem[],
  serverNotes: StickyNoteItem[],
  options?: {
    localIsDirty?: boolean;
    deletedIds?: Iterable<string>;
  },
): StickyNoteItem[] {
  const safeLocal = Array.isArray(localNotes) ? localNotes : [];
  const safeServer = Array.isArray(serverNotes) ? serverNotes : [];
  const deleted = new Set(options?.deletedIds || []);

  if (!options?.localIsDirty) {
    return safeServer.filter((note) => note && typeof note.id === 'string' && !deleted.has(note.id));
  }

  const seenIds = new Set<string>();
  const merged: StickyNoteItem[] = [];
  for (const note of safeLocal) {
    if (!note || typeof note.id !== 'string' || deleted.has(note.id)) continue;
    if (!seenIds.has(note.id)) {
      seenIds.add(note.id);
      merged.push(note);
    }
  }
  for (const note of safeServer) {
    if (!note || typeof note.id !== 'string' || deleted.has(note.id)) continue;
    if (!seenIds.has(note.id)) {
      seenIds.add(note.id);
      merged.push(note);
    }
  }
  return merged;
}
