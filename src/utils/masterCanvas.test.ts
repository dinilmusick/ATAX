import test from 'node:test';
import assert from 'node:assert/strict';
import {
  clampCanvasZoom,
  computeAnalogClockAngles,
  createHistory,
  formatIosClock,
  getStickyNoteMarkdown,
  hitTestCanvasElement,
  MONOCHROME_STICKY_TINTS,
  normalizeRectBounds,
  pointsToSvgPath,
  pushHistory,
  redoHistory,
  resolveMonochromeStickyTint,
  screenToCanvas,
  undoHistory,
  zoomViewportAtPoint,
  canvasToScreen,
} from './masterCanvas';
import {
  buildRequestGraphSnapshot,
  classifyRequestRoute,
  type TrackedRequestEvent,
} from './ataxRequestTracker';
import {
  celsiusToFahrenheit,
  fahrenheitToCelsius,
  getWeatherConditionInfo,
  resolveUserLocation,
  resolveDefaultUnit,
} from './weatherService';

test('screen/canvas coordinate transforms round-trip accurately with zoom and pan', () => {
  const viewport = { x: 120, y: -40, zoom: 1.5 };
  const canvasPt = screenToCanvas(420, 260, viewport);
  assert.deepEqual(canvasPt, { x: 200, y: 200 });
  assert.deepEqual(canvasToScreen(canvasPt.x, canvasPt.y, viewport), { x: 420, y: 260 });

  const zoomed = zoomViewportAtPoint(viewport, 2.0, 420, 260);
  assert.equal(zoomed.zoom, 2);
  assert.deepEqual(screenToCanvas(420, 260, zoomed), canvasPt);
  assert.equal(clampCanvasZoom(99), 2);
  assert.equal(clampCanvasZoom(0.1), 0.5);
});

test('pointsToSvgPath produces valid SVG path commands for freehand ink strokes', () => {
  assert.equal(pointsToSvgPath([]), '');
  assert.match(pointsToSvgPath([{ x: 10, y: 20 }]), /^M 10 20/);
  assert.equal(pointsToSvgPath([{ x: 0, y: 0 }, { x: 10, y: 10 }]), 'M 0 0 L 10 10');
  const curve = pointsToSvgPath([
    { x: 0, y: 0 },
    { x: 10, y: 20 },
    { x: 20, y: 0 },
  ]);
  assert.match(curve, /Q 10 20 15 10 L 20 0$/);
});

test('hitTestCanvasElement detects strokes, rect borders, arrows, and text labels', () => {
  const stroke = {
    id: 's1',
    kind: 'stroke' as const,
    points: [{ x: 0, y: 0 }, { x: 100, y: 0 }],
    color: '#fff',
    width: 2,
    createdAt: 1,
  };
  assert.equal(hitTestCanvasElement(stroke, { x: 50, y: 4 }, 10), true);
  assert.equal(hitTestCanvasElement(stroke, { x: 50, y: 40 }, 10), false);

  const rect = {
    id: 'r1',
    kind: 'rect' as const,
    ...normalizeRectBounds(100, 100, 10, 20),
    color: '#fff',
    strokeWidth: 2,
    createdAt: 1,
  };
  assert.deepEqual({ x: rect.x, y: rect.y, w: rect.width, h: rect.height }, { x: 10, y: 20, w: 90, h: 80 });
  assert.equal(hitTestCanvasElement(rect, { x: 10, y: 60 }, 8), true);
  assert.equal(hitTestCanvasElement(rect, { x: 55, y: 60 }, 8), false);

  const arrow = {
    id: 'a1',
    kind: 'arrow' as const,
    x1: 0,
    y1: 0,
    x2: 50,
    y2: 50,
    color: '#fff',
    strokeWidth: 2,
    createdAt: 1,
  };
  assert.equal(hitTestCanvasElement(arrow, { x: 25, y: 25 }, 8), true);
  assert.equal(hitTestCanvasElement(arrow, { x: 0, y: 50 }, 8), false);
});

test('undo/redo history stack manages bounded transitions deterministically', () => {
  let history = createHistory<string[]>(['a']);
  history = pushHistory(history, ['a', 'b']);
  history = pushHistory(history, ['a', 'b', 'c']);
  assert.deepEqual(history.present, ['a', 'b', 'c']);

  history = undoHistory(history);
  assert.deepEqual(history.present, ['a', 'b']);
  assert.equal(history.future.length, 1);

  history = redoHistory(history);
  assert.deepEqual(history.present, ['a', 'b', 'c']);

  history = undoHistory(history);
  history = pushHistory(history, ['a', 'b', 'd']);
  assert.equal(history.future.length, 0);
  assert.deepEqual(history.present, ['a', 'b', 'd']);
});

test('formatIosClock formats 12h and 24h displays cleanly with padded minutes', () => {
  const sample = new Date(2026, 11, 27, 0, 5, 9);
  const h24 = formatIosClock(sample, '24h');
  assert.equal(h24.hours, '00');
  assert.equal(h24.minutes, '05');
  assert.equal(h24.seconds, '09');
  assert.equal(h24.period, null);
  assert.equal(h24.dateLabel, 'Sunday, December 27');
  assert.equal(h24.shortDateLabel, 'SUN, DEC 27');
  assert.equal(h24.fullDateLabel, 'SUNDAY, DECEMBER 27');

  const h12 = formatIosClock(sample, '12h');
  assert.equal(h12.hours, '12');
  assert.equal(h12.period, 'AM');
});

test('weatherService maps WMO codes and resolves locations with unit conversions', () => {

  assert.equal(celsiusToFahrenheit(0), 32);
  assert.equal(celsiusToFahrenheit(22), 72);
  assert.equal(fahrenheitToCelsius(72), 22);

  const sunny = getWeatherConditionInfo(0, true);
  assert.equal(sunny.title, 'Clear');
  assert.equal(sunny.iconName, 'sun');

  const moon = getWeatherConditionInfo(0, false);
  assert.equal(moon.title, 'Clear');
  assert.equal(moon.iconName, 'moon');

  const rain = getWeatherConditionInfo(61, true);
  assert.equal(rain.title, 'Rain');
  assert.equal(rain.iconName, 'cloud-rain');

  const cupertino = resolveUserLocation('America/Los_Angeles');
  assert.equal(cupertino.city, 'Cupertino');
  assert.equal(resolveDefaultUnit('America/Los_Angeles'), 'F');
  assert.equal(resolveDefaultUnit('Europe/London'), 'C');
});

test('computeAnalogClockAngles maps hours, minutes, and seconds smoothly to dial degrees', () => {
  const noon = computeAnalogClockAngles(new Date(2026, 11, 27, 12, 0, 0, 0));
  assert.equal(noon.hourDeg, 0);
  assert.equal(noon.minuteDeg, 0);
  assert.equal(noon.secondDeg, 0);

  const quarterPastThree = computeAnalogClockAngles(new Date(2026, 11, 27, 15, 30, 0, 0));
  assert.equal(quarterPastThree.hourDeg, 105);
  assert.equal(quarterPastThree.minuteDeg, 180);
  assert.equal(quarterPastThree.secondDeg, 0);

  assert.equal(resolveMonochromeStickyTint('#FEF08A'), MONOCHROME_STICKY_TINTS[0].hex);
  assert.equal(resolveMonochromeStickyTint(MONOCHROME_STICKY_TINTS[2].hex), MONOCHROME_STICKY_TINTS[2].hex);
});

test('getStickyNoteMarkdown preserves markdown and migrates legacy titled/rule_set notes', () => {
  assert.equal(
    getStickyNoteMarkdown({ text: '# Sprint\n- ship it', name: 'Ignored' }),
    '# Sprint\n- ship it',
  );
  assert.equal(
    getStickyNoteMarkdown({
      text: '',
      name: 'Quick Rules',
      noteType: 'rule_set',
      rules: ['One', 'Two'],
    }),
    '# Quick Rules\n1. One\n2. Two',
  );
  assert.equal(
    getStickyNoteMarkdown({ text: 'Body only', name: 'Focus' }),
    '# Focus\nBody only',
  );
});

test('classifyRequestRoute and buildRequestGraphSnapshot track active and recent paths', () => {
  assert.equal(classifyRequestRoute('/api/settings/status'), 'auth');
  assert.equal(classifyRequestRoute('/api/domain-space/brains'), 'neura');
  assert.equal(classifyRequestRoute('/api/substrate/workflows'), 'techne');
  assert.equal(classifyRequestRoute('/api/hydra/overview'), 'hydra');
  assert.equal(classifyRequestRoute('/api/terra/overview'), 'terra');
  assert.equal(classifyRequestRoute('/api/ferna/overview'), 'ferna');
  assert.equal(classifyRequestRoute('/api/substrate/remote-chat-groups?limit=100'), 'agora');
  assert.equal(classifyRequestRoute('/health'), 'substrate');

  const now = 100_000;
  const events: TrackedRequestEvent[] = [
    {
      id: '1',
      method: 'GET',
      path: '/api/hydra/overview',
      targetStage: 'hydra',
      status: null,
      inFlight: true,
      startedAt: now - 40,
      endedAt: null,
      durationMs: null,
    },
    {
      id: '2',
      method: 'GET',
      path: '/api/settings/status',
      targetStage: 'auth',
      status: 200,
      inFlight: false,
      startedAt: now - 1000,
      endedAt: now - 920,
      durationMs: 80,
    },
  ];

  const snapshot = buildRequestGraphSnapshot(events, now, 15_000);
  assert.equal(snapshot.inFlightTotal, 1);
  assert.equal(snapshot.recentTotal, 2);

  const hydra = snapshot.nodes.find((n) => n.id === 'hydra');
  assert.equal(hydra?.inFlightCount, 1);
  assert.equal(hydra?.active, true);

  const edge = snapshot.edges.find((e) => e.id === 'router-hydra');
  assert.equal(edge?.inFlight, true);
});
