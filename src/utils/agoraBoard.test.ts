import test from 'node:test';
import assert from 'node:assert/strict';
import {
  applyBoardOps,
  buildBoardElementReference,
  buildFlowchartElements,
  commitBoardHistory,
  computeArrowSvgPath,
  createArrowElement,
  createBlankBoard,
  createBoardHistory,
  createBrowserElement,
  createShapeElement,
  exportBoardToSvg,
  fitBoundsToViewport,
  hitTestBoardElement,
  parseBoardOpsFromText,
  redoBoardHistory,
  resolveArrowEndpoints,
  screenToWorld,
  selectElementsInMarquee,
  smoothStrokePath,
  undoBoardHistory,
  worldToScreen,
  zoomBoardAtPoint,
} from './agoraBoard';

test('viewport transforms round-trip accurately and zoom keeps anchor fixed', () => {
  const vp = { x: 120, y: -40, zoom: 1.5 };
  const world = screenToWorld(420, 260, vp);
  const back = worldToScreen(world.x, world.y, vp);
  assert.ok(Math.abs(back.x - 420) < 0.01);
  assert.ok(Math.abs(back.y - 260) < 0.01);

  const zoomed = zoomBoardAtPoint(vp, 2.0, 500, 300);
  const before = screenToWorld(500, 300, vp);
  const after = screenToWorld(500, 300, zoomed);
  assert.ok(Math.abs(before.x - after.x) < 0.01);
  assert.ok(Math.abs(before.y - after.y) < 0.01);
});

test('smart arrow binding follows moved shape anchors and generates valid paths', () => {
  const a = createShapeElement('round-rect', 100, 100, 160, 80, 'Start', {}, 1, 'node_a');
  const b = createShapeElement('round-rect', 420, 100, 160, 80, 'End', {}, 1, 'node_b');
  const arrow = createArrowElement(0, 0, 10, 10, {
    startBinding: { elementId: a.id, anchor: 'right' },
    endBinding: { elementId: b.id, anchor: 'left' },
    routing: 'curved',
  });
  const pts1 = resolveArrowEndpoints(arrow, [a, b, arrow]);
  assert.equal(pts1.x1, 260);
  assert.equal(pts1.y1, 140);
  assert.equal(pts1.x2, 420);
  assert.equal(pts1.y2, 140);

  const movedB = { ...b, x: 520, y: 240 };
  const pts2 = resolveArrowEndpoints(arrow, [a, movedB, arrow]);
  assert.equal(pts2.x2, 520);
  assert.equal(pts2.y2, 280);

  const curved = computeArrowSvgPath(pts2.x1, pts2.y1, pts2.x2, pts2.y2, 'curved', 'right', 'left');
  assert.match(curved.d, /^M 260 140 C /);
  const elbow = computeArrowSvgPath(pts2.x1, pts2.y1, pts2.x2, pts2.y2, 'elbow', 'right', 'left');
  assert.match(elbow.d, /L 390 140 L 390 280 L 520 280/);
});

test('hit testing and marquee selection handle shapes and arrows', () => {
  const rect = createShapeElement('rect', 50, 50, 120, 60, 'Box', {}, 1, 'r1');
  const arrow = createArrowElement(100, 200, 300, 200, { id: 'a1' });
  assert.equal(hitTestBoardElement(rect, { x: 80, y: 80 }, [rect, arrow]), true);
  assert.equal(hitTestBoardElement(rect, { x: 400, y: 400 }, [rect, arrow]), false);
  assert.equal(hitTestBoardElement(arrow, { x: 200, y: 204 }, [rect, arrow]), true);

  const selected = selectElementsInMarquee([rect, arrow], { x: 40, y: 40, width: 140, height: 100 });
  assert.deepEqual(selected, ['r1']);
});

test('undo and redo history restores board states deterministically', () => {
  const s1 = createShapeElement('ellipse', 0, 0, 100, 60, 'One', {}, 1, 's1');
  const s2 = createShapeElement('diamond', 200, 0, 100, 80, 'Two', {}, 2, 's2');
  let h = createBoardHistory([]);
  h = commitBoardHistory(h, [s1]);
  h = commitBoardHistory(h, [s1, s2]);
  assert.equal(h.present.length, 2);
  h = undoBoardHistory(h);
  assert.equal(h.present.length, 1);
  assert.equal(h.present[0].id, 's1');
  h = redoBoardHistory(h);
  assert.equal(h.present.length, 2);
});

test('board element reference captures upstream and downstream connections', () => {
  const board = createBlankBoard('grp_test', 'Planning');
  const a = createShapeElement('round-rect', 0, 0, 150, 70, 'Ingest', {}, 1, 'el_a');
  const b = createShapeElement('round-rect', 260, 0, 150, 70, 'Analyze', {}, 1, 'el_b');
  const c = createBrowserElement(520, 0, 'https://example.org', 'Docs Browser', 2, null, 'el_c');
  const arr1 = createArrowElement(0, 0, 1, 1, {
    startBinding: { elementId: a.id, anchor: 'right' },
    endBinding: { elementId: b.id, anchor: 'left' },
  });
  const arr2 = createArrowElement(0, 0, 1, 1, {
    startBinding: { elementId: b.id, anchor: 'right' },
    endBinding: { elementId: c.id, anchor: 'left' },
  });
  board.elements = [a, b, c, arr1, arr2];

  const ref = buildBoardElementReference(board, b);
  assert.equal(ref.title, 'Analyze');
  assert.deepEqual(ref.connectedFrom, ['Ingest']);
  assert.deepEqual(ref.connectedTo, ['Docs Browser']);
});

test('parseBoardOpsFromText extracts valid atax-board-ops and ignores malformed blocks', () => {
  const msg = [
    'Here is your revised architecture:',
    '```atax-board-ops',
    '{"summary":"Build pipeline","ops":[{"op":"create_flowchart","title":"Pipeline","nodes":[{"id":"n1","label":"Source"},{"id":"n2","label":"Build"}],"edges":[{"from":"n1","to":"n2","label":"push"}]}]}',
    '```',
    '```atax-board-ops',
    '{not valid json',
    '```',
  ].join('\n');

  const parsed = parseBoardOpsFromText(msg);
  assert.equal(parsed.payloads.length, 1);
  assert.equal(parsed.payloads[0].summary, 'Build pipeline');
  assert.match(parsed.cleanedText, /Here is your revised architecture/);

  const applied = applyBoardOps([], parsed.payloads[0].ops);
  assert.equal(applied.appliedCount, 1);
  assert.ok(applied.elements.some((e) => e.kind === 'frame' && e.title === 'Pipeline'));
  assert.ok(applied.elements.some((e) => e.kind === 'shape' && e.text === 'Source'));
  assert.ok(applied.elements.some((e) => e.kind === 'shape' && e.text === 'Build'));
  assert.ok(applied.elements.some((e) => e.kind === 'arrow' && e.label === 'push'));
});

test('applyBoardOps updates and deletes existing elements and cleans orphan arrows', () => {
  const a = createShapeElement('rect', 0, 0, 140, 70, 'Alpha', {}, 1, 'node_alpha');
  const b = createShapeElement('rect', 240, 0, 140, 70, 'Beta', {}, 1, 'node_beta');
  const arr = createArrowElement(0, 0, 1, 1, {
    startBinding: { elementId: a.id, anchor: 'right' },
    endBinding: { elementId: b.id, anchor: 'left' },
  });

  const updated = applyBoardOps([a, b, arr], [
    { op: 'update', id: 'node_alpha', patch: { text: 'Alpha v2', style: { stroke: '#34D399' } } },
  ]);
  const alpha = updated.elements.find((e) => e.id === 'node_alpha');
  assert.equal(alpha?.kind, 'shape');
  assert.equal((alpha as { text: string }).text, 'Alpha v2');
  assert.equal(alpha?.style.stroke, '#34D399');

  const deleted = applyBoardOps(updated.elements, [{ op: 'delete', id: 'node_beta' }]);
  assert.equal(deleted.elements.length, 1);
  assert.equal(deleted.elements[0].id, 'node_alpha');
});

test('buildFlowchartElements, smoothStrokePath, fitBoundsToViewport, and exportBoardToSvg work cleanly', () => {
  const flow = buildFlowchartElements(
    [{ id: '1', label: 'A' }, { id: '2', label: 'B' }, { id: '3', label: 'C' }],
    [{ from: '1', to: '2' }, { from: '2', to: '3' }],
    { direction: 'LR' }
  );
  assert.equal(flow.length, 5);
  assert.match(smoothStrokePath([{ x: 0, y: 0 }, { x: 10, y: 5 }, { x: 20, y: 15 }]), /^M 0\.0 0\.0 Q /);

  const vp = fitBoundsToViewport({ x: 0, y: 0, width: 800, height: 400 }, 1200, 800, 80);
  assert.ok(vp.zoom > 0.2 && vp.zoom <= 1.2);

  const board = createBlankBoard('w1', 'Test');
  board.elements = flow;
  const svg = exportBoardToSvg(board);
  assert.match(svg, /^<svg /);
  assert.match(svg, /<\/svg>$/);
});
