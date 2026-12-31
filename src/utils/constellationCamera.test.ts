import test from 'node:test';
import assert from 'node:assert/strict';
import {
  CAMERA_LAYER_DEPTHS,
  MAX_CAMERA_ZOOM,
  MIN_CAMERA_ZOOM,
  accumulateScrollPan,
  clampZoom,
  computeBackdropOverscan,
  computeNavigationState,
  computePaginatedConstellationLayout,
  computeParallaxLayerTransform,
  computeZoomedNodeViewportPoint,
  stepZoom,
} from './constellationCamera';

test('clampZoom and stepZoom stay within safe zoom bounds', () => {
  assert.equal(clampZoom(0.1), MIN_CAMERA_ZOOM);
  assert.equal(clampZoom(99), MAX_CAMERA_ZOOM);
  assert.equal(clampZoom(Number.NaN), 1.0);
  assert.ok(stepZoom(1.0, 1) > 1.0);
  assert.ok(stepZoom(1.0, -1) < 1.0);
  assert.equal(stepZoom(MAX_CAMERA_ZOOM, 1), MAX_CAMERA_ZOOM);
  assert.equal(stepZoom(MIN_CAMERA_ZOOM, -1), MIN_CAMERA_ZOOM);
});

test('computeNavigationState shows arrows strictly based on available left/right constellations', () => {
  const empty = computeNavigationState(0, 0);
  assert.equal(empty.hasPrev, false);
  assert.equal(empty.hasNext, false);

  const single = computeNavigationState(0, 1);
  assert.equal(single.hasPrev, false);
  assert.equal(single.hasNext, false);

  const first = computeNavigationState(0, 3);
  assert.equal(first.hasPrev, false);
  assert.equal(first.hasNext, true);
  assert.equal(first.nextIndex, 1);

  const middle = computeNavigationState(1, 3);
  assert.equal(middle.hasPrev, true);
  assert.equal(middle.hasNext, true);
  assert.equal(middle.prevIndex, 0);
  assert.equal(middle.nextIndex, 2);

  const last = computeNavigationState(2, 3);
  assert.equal(last.hasPrev, true);
  assert.equal(last.hasNext, false);
  assert.equal(last.prevIndex, 1);
});

test('parallax transforms increase displacement and zoom scale for nearer layers', () => {
  const backdrop = computeParallaxLayerTransform(1, 1.4, 1200, CAMERA_LAYER_DEPTHS.backdrop);
  const far = computeParallaxLayerTransform(1, 1.4, 1200, CAMERA_LAYER_DEPTHS.farStars);
  const mid = computeParallaxLayerTransform(1, 1.4, 1200, CAMERA_LAYER_DEPTHS.midStars);
  const near = computeParallaxLayerTransform(1, 1.4, 1200, CAMERA_LAYER_DEPTHS.nearStars);
  const stage = computeParallaxLayerTransform(1, 1.4, 1200, CAMERA_LAYER_DEPTHS.stage);

  assert.ok(Math.abs(backdrop.translateX) < Math.abs(far.translateX));
  assert.ok(Math.abs(far.translateX) < Math.abs(mid.translateX));
  assert.ok(Math.abs(mid.translateX) < Math.abs(near.translateX));
  assert.ok(Math.abs(near.translateX) < Math.abs(stage.translateX));

  assert.ok(backdrop.scale < far.scale);
  assert.ok(far.scale < mid.scale);
  assert.ok(mid.scale < near.scale);
  assert.ok(near.scale < stage.scale);
});

test('computeBackdropOverscan covers full pan range and zoom-out margins', () => {
  const overscan = computeBackdropOverscan(4, 1200, CAMERA_LAYER_DEPTHS.backdrop.pan);
  assert.ok(overscan.leftPx < 0);
  assert.ok(overscan.topPx < 0);
  assert.ok(overscan.widthPx > 1200 + 3 * 1200 * CAMERA_LAYER_DEPTHS.backdrop.pan);
});

test('accumulateScrollPan triggers single-step paging cleanly on wheel deltas', () => {
  const partial = accumulateScrollPan(0, 0, 20, 44);
  assert.equal(partial.step, 0);
  assert.equal(partial.remainder, 20);

  const next = accumulateScrollPan(partial.remainder, 0, 30, 44);
  assert.equal(next.step, 1);
  assert.equal(next.remainder, 0);

  const prev = accumulateScrollPan(0, -60, 0, 44);
  assert.equal(prev.step, -1);
  assert.equal(prev.remainder, 0);
});

test('paginated layout isolates Working Brains and Long-Term Brains onto separate pages', () => {
  const layout = computePaginatedConstellationLayout(
    [
      {
        id: 'working-brains',
        label: 'Working Brains (5)',
        motif: 'brain',
        tone: 'primary',
        hasAddSlot: true,
        items: Array.from({ length: 5 }, (_, i) => ({ id: `wb-${i}`, label: `WB ${i}` })),
      },
      {
        id: 'system-brains',
        label: 'Long-Term Brains',
        motif: 'system-brain',
        tone: 'secondary',
        hasAddSlot: true,
        items: [{ id: 'primary', label: 'Primary Brain' }],
      },
    ],
    { width: 1200 },
  );

  assert.equal(layout.totalPages, 2);
  assert.equal(layout.pages.length, 2);
  assert.equal(layout.pages[0].id, 'working-brains');
  assert.equal(layout.pages[1].id, 'system-brains');
  assert.equal(layout.pages[0].nodes.length, 5);
  assert.equal(layout.pages[1].nodes.length, 1);

  for (const page of layout.pages) {
    assert.ok(page.orbitalRings.length >= 2);
    for (const node of page.nodes) {
      assert.ok(node.x >= 80 && node.x <= layout.pageWidth - 80);
      assert.ok(node.y >= 70 && node.y <= layout.pageHeight - 100);
      assert.ok(node.ringDurationSec > 0);
      assert.ok(node.glowDurationSec > 0);
      assert.ok(node.spinDurationSec >= 15 && node.spinDurationSec <= 30);
      assert.ok(node.spinDirection === 'cw' || node.spinDirection === 'ccw');
    }
  }

  assert.ok(layout.farStars.length >= 40);
  assert.ok(layout.midStars.length >= 30);
  assert.ok(layout.nearStars.length >= 16);
  const starVariants = new Set(layout.farStars.map((s) => s.animVariant));
  assert.ok(starVariants.size >= 2, 'stars should use varied random-seeded animation variants');
  const uniqueDurations = new Set(layout.farStars.map((s) => s.twinkleDurationSec));
  assert.ok(uniqueDurations.size >= 8, 'stars should have individual twinkle durations');
  assert.ok(layout.nebulaClouds.length >= 4);
  assert.ok(layout.shootingStars.length >= 4);

  const fsLayout = computePaginatedConstellationLayout(
    [{ id: 'working', label: 'Working Brains', items: [{ id: 'a', label: 'A' }] }],
    { width: 1440, height: 900, fullScreen: true },
  );
  assert.equal(fsLayout.pageWidth, 1440);
  assert.equal(fsLayout.pageHeight, 900);
});

test('computeZoomedNodeViewportPoint scales around the page center', () => {
  const unzoomed = computeZoomedNodeViewportPoint(700, 260, 1200, 500, 1.0, 0.46);
  assert.equal(unzoomed.x, 700);
  assert.equal(unzoomed.y, 260);

  const zoomed = computeZoomedNodeViewportPoint(700, 260, 1200, 500, 1.5, 0.46);
  assert.equal(zoomed.x, 750);
  assert.equal(zoomed.y, 275);
});

test('paginated constellation enforces hard minimum node spacing after rescaling', () => {
  const layout = computePaginatedConstellationLayout(
    [
      {
        id: 'dense',
        label: 'Dense Group',
        items: Array.from({ length: 10 }, (_, i) => ({ id: `d-${i}`, label: `Node ${i}` })),
      },
    ],
    { width: 1280, height: 720, fullScreen: true },
  );
  const nodes = layout.pages[0].nodes;
  for (let i = 0; i < nodes.length; i += 1) {
    for (let j = i + 1; j < nodes.length; j += 1) {
      const dist = Math.hypot(nodes[j].x - nodes[i].x, nodes[j].y - nodes[i].y);
      assert.ok(dist >= 120, `expected spaced paginated nodes >= 120px, got ${dist}`);
    }
  }
});

test('focus pan centers node on click, shifts left on double-click, and cycles arrows', async () => {
  const { computeFocusPanToCenterNode, computeFocusPanToLeftNode, cycleNodeIndex } = await import('./constellationCamera');
  const centerPan = computeFocusPanToCenterNode({ x: 300, y: 200 }, 1200, 800, 1.0);
  assert.equal(centerPan.x, 300);
  assert.equal(centerPan.y, 200);

  const leftPan = computeFocusPanToLeftNode({ x: 700, y: 400 }, 1200, 800, 1.0);
  assert.ok(leftPan.x < 0, 'node at x=700 should shift left');
  assert.ok(700 + leftPan.x <= 300, 'node should land on left side of viewport');
  assert.equal(leftPan.y, 0);

  assert.equal(cycleNodeIndex(0, 4, 1), 1);
  assert.equal(cycleNodeIndex(3, 4, 1), 0);
  assert.equal(cycleNodeIndex(0, 4, -1), 3);
  assert.equal(cycleNodeIndex(-1, 4, 1), 0);
  assert.equal(cycleNodeIndex(-1, 0, 1), -1);
});

test('shouldIgnoreConstellationWheel ignores overlays, dialogs, and controls while allowing bare stage wheel', async () => {
  const { CONSTELLATION_WHEEL_IGNORE_SELECTOR, shouldIgnoreConstellationWheel } = await import('./constellationCamera');

  assert.equal(shouldIgnoreConstellationWheel(null), false);
  assert.equal(shouldIgnoreConstellationWheel(undefined), false);

  const stageTarget = {
    closest: () => null,
  };
  assert.equal(shouldIgnoreConstellationWheel(stageTarget), false);

  const detailOverlayTarget = {
    closest: (selector: string) =>
      selector.includes('[data-constellation-detail-overlay]') ? {} : null,
  };
  assert.equal(shouldIgnoreConstellationWheel(detailOverlayTarget), true);

  const dialogTarget = {
    closest: (selector: string) =>
      selector === CONSTELLATION_WHEEL_IGNORE_SELECTOR ? { tagName: 'ASIDE' } : null,
  };
  assert.equal(shouldIgnoreConstellationWheel(dialogTarget), true);
});

test('multi-select, marquee rect hit testing, and context menu clamping behave accurately', async () => {
  const {
    clampContextMenuPosition,
    findNodeIdsInSelectionRect,
    normalizeSelectionRect,
    toggleMultiSelection,
  } = await import('./constellationCamera');

  assert.deepEqual(toggleMultiSelection([], 'a', false), ['a']);
  assert.deepEqual(toggleMultiSelection(['a'], 'b', true), ['a', 'b']);
  assert.deepEqual(toggleMultiSelection(['a', 'b'], 'a', true), ['b']);
  assert.deepEqual(toggleMultiSelection(['a', 'b'], 'c', false), ['c']);

  const rect = normalizeSelectionRect({ x: 300, y: 240 }, { x: 100, y: 120 });
  assert.deepEqual(rect, { x: 100, y: 120, width: 200, height: 120 });

  const hits = findNodeIdsInSelectionRect(
    [
      { id: 'inside', x: 180, y: 180, radiusPx: 24 },
      { id: 'edge-touch', x: 85, y: 150, radiusPx: 20 },
      { id: 'outside', x: 400, y: 400, radiusPx: 24 },
    ],
    rect,
  );
  assert.deepEqual(hits, ['inside', 'edge-touch']);

  assert.deepEqual(clampContextMenuPosition(1400, 880, 220, 140, 1440, 900, 10), {
    x: 1210,
    y: 750,
  });
  assert.deepEqual(clampContextMenuPosition(-5, -20, 220, 140, 1440, 900, 10), {
    x: 10,
    y: 10,
  });
});
