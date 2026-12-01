import type { GraphViewport, SavedViewportsMap } from '../types/substrate';

export const VIEWPORT_STORAGE_KEY = 'atax.graphViewports.v1';

export function isValidViewport(vp: unknown): vp is GraphViewport {
  if (!vp || typeof vp !== 'object' || Array.isArray(vp)) return false;
  const candidate = vp as Partial<GraphViewport>;
  return (
    typeof candidate.x === 'number' &&
    Number.isFinite(candidate.x) &&
    typeof candidate.y === 'number' &&
    Number.isFinite(candidate.y) &&
    typeof candidate.zoom === 'number' &&
    Number.isFinite(candidate.zoom) &&
    candidate.zoom > 0
  );
}

export function normalizeSavedViewports(raw: unknown): SavedViewportsMap {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const result: SavedViewportsMap = {};
  for (const [scopeKey, vp] of Object.entries(raw as Record<string, unknown>)) {
    if (scopeKey && isValidViewport(vp)) {
      result[scopeKey] = {
        x: Math.round(vp.x * 100) / 100,
        y: Math.round(vp.y * 100) / 100,
        zoom: Math.round(vp.zoom * 10000) / 10000,
      };
    }
  }
  return result;
}

export function loadSavedViewports(): SavedViewportsMap {
  if (typeof window === 'undefined' || typeof window.localStorage === 'undefined') {
    return {};
  }
  try {
    const raw = window.localStorage.getItem(VIEWPORT_STORAGE_KEY);
    if (!raw) return {};
    return normalizeSavedViewports(JSON.parse(raw));
  } catch {
    return {};
  }
}

export function getStoredViewport(scopeKey: string): GraphViewport | null {
  if (!scopeKey) return null;
  const map = loadSavedViewports();
  const vp = map[scopeKey];
  return isValidViewport(vp) ? vp : null;
}

export function saveSavedViewportsMap(
  map: SavedViewportsMap,
  onSync?: () => void
): SavedViewportsMap {
  const normalized = normalizeSavedViewports(map);
  if (typeof window !== 'undefined' && typeof window.localStorage !== 'undefined') {
    try {
      window.localStorage.setItem(VIEWPORT_STORAGE_KEY, JSON.stringify(normalized));
      onSync?.();
    } catch {
      // ignore storage quota errors
    }
  }
  return normalized;
}

export function saveSavedViewport(
  scopeKey: string,
  viewport: GraphViewport,
  onSync?: () => void
): SavedViewportsMap {
  const current = loadSavedViewports();
  if (!scopeKey || !isValidViewport(viewport)) return current;
  const next: SavedViewportsMap = {
    ...current,
    [scopeKey]: {
      x: Math.round(viewport.x * 100) / 100,
      y: Math.round(viewport.y * 100) / 100,
      zoom: Math.round(viewport.zoom * 10000) / 10000,
    },
  };
  return saveSavedViewportsMap(next, onSync);
}

export function resolveInitialViewportAction(
  scopeKey: string,
  savedViewports: SavedViewportsMap
): { mode: 'restore'; viewport: GraphViewport } | { mode: 'fit' } {
  const saved = savedViewports[scopeKey];
  if (isValidViewport(saved)) {
    return { mode: 'restore', viewport: saved };
  }
  return { mode: 'fit' };
}

export function computeOriginViewport(currentZoom?: number): GraphViewport {
  const zoom =
    typeof currentZoom === 'number' && Number.isFinite(currentZoom) && currentZoom > 0
      ? Math.round(currentZoom * 10000) / 10000
      : 1;
  return { x: 0, y: 0, zoom };
}

export function shouldIgnoreViewportShortcut(
  target: { tagName?: string; isContentEditable?: boolean } | null | undefined
): boolean {
  if (!target) return false;
  if (target.isContentEditable) return true;
  const tag = (target.tagName || '').toUpperCase();
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT';
}
