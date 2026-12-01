import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  computeOriginViewport,
  getStoredViewport,
  isValidViewport,
  normalizeSavedViewports,
  resolveInitialViewportAction,
  shouldIgnoreViewportShortcut,
} from './graphViewport.ts';

describe('graphViewport utilities', () => {
  it('validates viewport objects strictly', () => {
    assert.equal(isValidViewport({ x: 120, y: -45, zoom: 0.85 }), true);
    assert.equal(isValidViewport({ x: 0, y: 0, zoom: 1 }), true);
    assert.equal(isValidViewport({ x: 0, y: 0, zoom: 0 }), false);
    assert.equal(isValidViewport({ x: Number.NaN, y: 0, zoom: 1 }), false);
    assert.equal(isValidViewport(null), false);
    assert.equal(isValidViewport([]), false);
  });

  it('normalizes saved viewports map and drops invalid entries', () => {
    const normalized = normalizeSavedViewports({
      'visions:root': { x: 10.1234, y: -22.5678, zoom: 0.75 },
      badScope: { x: 0, y: 0, zoom: -1 },
      'systems:root': { x: 0, y: 0, zoom: 1.25 },
    });
    assert.deepEqual(Object.keys(normalized), ['visions:root', 'systems:root']);
    assert.deepEqual(normalized['visions:root'], { x: 10.12, y: -22.57, zoom: 0.75 });
  });

  it('restores saved viewport when present and falls back to fit when absent', () => {
    const map = {
      'visions:root': { x: 240, y: -80, zoom: 0.68 },
    };
    assert.deepEqual(resolveInitialViewportAction('visions:root', map), {
      mode: 'restore',
      viewport: { x: 240, y: -80, zoom: 0.68 },
    });
    assert.deepEqual(resolveInitialViewportAction('visions:vision:v1', map), {
      mode: 'fit',
    });
  });

  it('computes origin viewport preserving valid current zoom', () => {
    assert.deepEqual(computeOriginViewport(0.72), { x: 0, y: 0, zoom: 0.72 });
    assert.deepEqual(computeOriginViewport(0), { x: 0, y: 0, zoom: 1 });
    assert.deepEqual(computeOriginViewport(undefined), { x: 0, y: 0, zoom: 1 });
  });

  it('ignores keyboard shortcut inside editable inputs', () => {
    assert.equal(shouldIgnoreViewportShortcut({ tagName: 'INPUT' }), true);
    assert.equal(shouldIgnoreViewportShortcut({ tagName: 'textarea' }), true);
    assert.equal(shouldIgnoreViewportShortcut({ tagName: 'SELECT' }), true);
    assert.equal(shouldIgnoreViewportShortcut({ tagName: 'DIV', isContentEditable: true }), true);
    assert.equal(shouldIgnoreViewportShortcut({ tagName: 'DIV', isContentEditable: false }), false);
    assert.equal(shouldIgnoreViewportShortcut(null), false);
  });

  it('safely handles getStoredViewport when window is undefined', () => {
    assert.equal(getStoredViewport(''), null);
    assert.equal(getStoredViewport('visions:root'), null);
  });
});
