export type UILayerKind = 'canvas' | 'overlay' | 'dialog' | 'menu';

export const LAYER_ATTR = 'data-atax-layer';
export const LAYER_KIND_ATTR = 'data-atax-layer-kind';

export interface LayerNodeLike {
  hasAttribute?: (name: string) => boolean;
  getAttribute?: (name: string) => string | null;
  closest?: (selector: string) => LayerNodeLike | null;
  parentElement?: LayerNodeLike | null;
  contains?: (other: unknown) => boolean;
}

/**
 * Returns the nearest enclosing UI layer boundary element (`[data-atax-layer="true"]`)
 * for a given DOM event target.
 */
export function findOwningLayer(target: EventTarget | LayerNodeLike | null | undefined): LayerNodeLike | null {
  if (!target || typeof target !== 'object') return null;
  const candidate = target as LayerNodeLike;
  if (typeof candidate.closest === 'function') {
    const found = candidate.closest(`[${LAYER_ATTR}="true"]`);
    if (found) return found;
  }
  let curr: LayerNodeLike | null | undefined = candidate;
  while (curr) {
    if (typeof curr.getAttribute === 'function' && curr.getAttribute(LAYER_ATTR) === 'true') {
      return curr;
    }
    if (typeof curr.hasAttribute === 'function' && curr.hasAttribute(LAYER_ATTR)) {
      return curr;
    }
    curr = curr.parentElement;
  }
  return null;
}

/**
 * Returns true strictly when `target` lies inside `layerEl` AND no deeper nested
 * UI layer boundary (such as an overlay, dialog, context menu, or inner constellation)
 * sits between `target` and `layerEl`.
 *
 * This guarantees categorical layer isolation even when child layers are mounted
 * inside the same React tree and synthetic events would otherwise bubble upward.
 */
export function isEventOwnedByLayer(
  target: EventTarget | LayerNodeLike | null | undefined,
  layerEl: LayerNodeLike | null | undefined,
): boolean {
  if (!target || !layerEl) return false;
  if (typeof layerEl.contains === 'function' && !layerEl.contains(target)) {
    return false;
  }
  const owner = findOwningLayer(target);
  return owner === layerEl;
}

/**
 * Stops propagation on a React synthetic or native DOM event without interfering
 * with default browser actions inside the owning layer.
 */
export function stopLayerEventPropagation(event: { stopPropagation?: () => void } | null | undefined): void {
  event?.stopPropagation?.();
}

/**
 * Returns the kind of the nearest owning UI layer, or null if none exists.
 */
export function getOwningLayerKind(target: EventTarget | LayerNodeLike | null | undefined): UILayerKind | null {
  const owner = findOwningLayer(target);
  if (!owner || typeof owner.getAttribute !== 'function') return null;
  const raw = owner.getAttribute(LAYER_KIND_ATTR);
  if (raw === 'canvas' || raw === 'overlay' || raw === 'dialog' || raw === 'menu') {
    return raw;
  }
  return null;
}
