import assert from 'node:assert/strict';
import test from 'node:test';
import {
  LAYER_ATTR,
  LAYER_KIND_ATTR,
  findOwningLayer,
  getOwningLayerKind,
  isEventOwnedByLayer,
  stopLayerEventPropagation,
  type LayerNodeLike,
} from './uiLayerIsolation';

function makeNode(
  attrs: Record<string, string> = {},
  parent: MockNode | null = null,
): MockNode {
  const node = new MockNode(attrs, parent);
  if (parent) parent.children.push(node);
  return node;
}

class MockNode implements LayerNodeLike {
  attrs: Record<string, string>;
  parentElement: MockNode | null;
  children: MockNode[] = [];

  constructor(attrs: Record<string, string> = {}, parent: MockNode | null = null) {
    this.attrs = attrs;
    this.parentElement = parent;
  }

  hasAttribute(name: string): boolean {
    return name in this.attrs;
  }

  getAttribute(name: string): string | null {
    return name in this.attrs ? this.attrs[name] : null;
  }

  contains(other: unknown): boolean {
    let curr = other as MockNode | null | undefined;
    while (curr) {
      if (curr === this) return true;
      curr = curr.parentElement;
    }
    return false;
  }

  closest(selector: string): LayerNodeLike | null {
    if (selector === `[${LAYER_ATTR}="true"]`) {
      let curr: MockNode | null = this;
      while (curr) {
        if (curr.attrs[LAYER_ATTR] === 'true') return curr;
        curr = curr.parentElement;
      }
    }
    return null;
  }
}

test('isEventOwnedByLayer isolates nested constellations inside overlays from outer canvas', () => {
  const outerCanvas = makeNode({ [LAYER_ATTR]: 'true', [LAYER_KIND_ATTR]: 'canvas' });
  const outerStar = makeNode({}, outerCanvas);
  const detailOverlay = makeNode({ [LAYER_ATTR]: 'true', [LAYER_KIND_ATTR]: 'overlay' }, outerCanvas);
  const innerCanvas = makeNode({ [LAYER_ATTR]: 'true', [LAYER_KIND_ATTR]: 'canvas' }, detailOverlay);
  const innerStar = makeNode({}, innerCanvas);
  const contextMenu = makeNode({ [LAYER_ATTR]: 'true', [LAYER_KIND_ATTR]: 'menu' }, innerCanvas);
  const menuButton = makeNode({}, contextMenu);

  assert.equal(findOwningLayer(outerStar), outerCanvas);
  assert.equal(isEventOwnedByLayer(outerStar, outerCanvas), true);

  // Events on inner canvas belong strictly to innerCanvas, NOT detailOverlay or outerCanvas.
  assert.equal(findOwningLayer(innerStar), innerCanvas);
  assert.equal(isEventOwnedByLayer(innerStar, innerCanvas), true);
  assert.equal(isEventOwnedByLayer(innerStar, detailOverlay), false);
  assert.equal(isEventOwnedByLayer(innerStar, outerCanvas), false);

  // Events on a context menu belong strictly to the menu layer.
  assert.equal(getOwningLayerKind(menuButton), 'menu');
  assert.equal(isEventOwnedByLayer(menuButton, contextMenu), true);
  assert.equal(isEventOwnedByLayer(menuButton, innerCanvas), false);
  assert.equal(isEventOwnedByLayer(menuButton, outerCanvas), false);

  // Unrelated elements outside the layer are rejected.
  const externalDialog = makeNode({ [LAYER_ATTR]: 'true', [LAYER_KIND_ATTR]: 'dialog' });
  assert.equal(isEventOwnedByLayer(externalDialog, outerCanvas), false);
  assert.equal(getOwningLayerKind(externalDialog), 'dialog');
});

test('isEventOwnedByLayer handles null/undefined inputs safely', () => {
  const canvas = makeNode({ [LAYER_ATTR]: 'true', [LAYER_KIND_ATTR]: 'canvas' });
  assert.equal(findOwningLayer(null), null);
  assert.equal(findOwningLayer(undefined), null);
  assert.equal(isEventOwnedByLayer(null, canvas), false);
  assert.equal(isEventOwnedByLayer(canvas, null), false);
});

test('stopLayerEventPropagation invokes stopPropagation when present', () => {
  let called = 0;
  stopLayerEventPropagation({ stopPropagation: () => { called += 1; } });
  assert.equal(called, 1);
  assert.doesNotThrow(() => stopLayerEventPropagation(undefined));
});
