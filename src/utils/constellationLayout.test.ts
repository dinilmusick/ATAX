import test from 'node:test';
import assert from 'node:assert/strict';
import {
  computeConstellationLayout,
  computeHoverCardPlacement,
  computeProportionalShares,
  leafAngleForId,
  leafVariantForId,
  shortConstellationLabel,
} from './constellationLayout';

test('deterministic leaf variant and angle remain stable per id', () => {
  const v1 = leafVariantForId('working-brain-1');
  const v2 = leafVariantForId('working-brain-1');
  assert.equal(v1, v2);
  assert.equal(leafAngleForId('working-brain-1'), leafAngleForId('working-brain-1'));
  assert.ok(leafAngleForId('working-brain-1') >= -23 && leafAngleForId('working-brain-1') <= 23);
});

test('shortConstellationLabel removes parenthetical repo suffix and truncates cleanly', () => {
  assert.equal(shortConstellationLabel('Hela (dextro1n1laevo/Hela)'), 'Hela');
  assert.equal(shortConstellationLabel('ATAX v2 Integration'), 'ATAX v2');
  assert.equal(shortConstellationLabel('Hydra / Hydrive', 14), 'Hydra Hydrive');
  assert.equal(shortConstellationLabel('Primary Brain'), 'Primary Brain');
  assert.equal(shortConstellationLabel(undefined), '');
  assert.equal(shortConstellationLabel(null), '');
  assert.equal(shortConstellationLabel('   '), '');
});

test('proportional shares keep two groups almost equal while weighting by count', () => {
  const [workingShare, longTermShare] = computeProportionalShares([7, 1]);
  assert.ok(workingShare > longTermShare, 'larger group should get slightly more space');
  assert.ok(workingShare >= 0.5 && workingShare <= 0.62, `unexpected working share: ${workingShare}`);
  assert.ok(longTermShare >= 0.38 && longTermShare <= 0.5, `unexpected long-term share: ${longTermShare}`);
  assert.ok(Math.abs(workingShare + longTermShare - 1) < 0.0001);
});

test('hero dual layout uses side-by-side almost-equal sectors, no edges, no framed tile, and separated nodes', () => {
  const layout = computeConstellationLayout([
    {
      id: 'working',
      label: 'Working Brains (7)',
      motif: 'brain',
      tone: 'primary',
      hasAddSlot: true,
      items: Array.from({ length: 7 }, (_, i) => ({
        id: `wb-${i}`,
        label: `Brain ${i + 1}`,
      })),
    },
    {
      id: 'system',
      label: 'Long-term Brains',
      motif: 'system-brain',
      tone: 'secondary',
      hasAddSlot: true,
      items: [{ id: 'primary', label: 'Primary Brain' }],
    },
  ]);

  assert.equal(layout.mode, 'hero-dual');
  assert.equal(layout.groups.length, 2);
  const [workingGroup, longTermGroup] = layout.groups;

  // Side-by-side horizontal placement (not stacked top and bottom).
  assert.ok(workingGroup.cx < longTermGroup.cx);
  assert.ok(Math.abs(workingGroup.cy - longTermGroup.cy) < 40);
  const ratio = workingGroup.sectorWidth / longTermGroup.sectorWidth;
  assert.ok(ratio >= 1.0 && ratio <= 1.65, `expected almost-equal sectors, got ratio ${ratio}`);

  // No big framed orange add tiles, no connecting edges anywhere.
  assert.equal(workingGroup.addStyle, 'plus-star');
  assert.equal(longTermGroup.addStyle, 'plus-star');
  assert.equal(workingGroup.edges.length, 0);
  assert.equal(longTermGroup.edges.length, 0);
  assert.equal(layout.ambientEdges.length, 0);

  // Light force solver keeps Working Brain nodes well separated inside bounds.
  const nodesA = workingGroup.nodes;
  for (let i = 0; i < nodesA.length; i += 1) {
    assert.ok(nodesA[i].x > 0 && nodesA[i].x < layout.width);
    assert.ok(nodesA[i].y > 0 && nodesA[i].y < layout.height);
    assert.ok(nodesA[i].wobbleDurationSec >= 13 && nodesA[i].wobbleDurationSec <= 22);
    assert.ok(nodesA[i].glowDurationSec >= 6 && nodesA[i].glowDurationSec <= 12);
    for (let j = i + 1; j < nodesA.length; j += 1) {
      const dist = Math.hypot(nodesA[j].x - nodesA[i].x, nodesA[j].y - nodesA[i].y);
      assert.ok(dist >= 70, `Expected well-separated force nodes, got ${dist}`);
    }
  }

  // Rich animated starfield + sparse shooting stars.
  assert.ok(layout.ambientStars.length >= 46);
  assert.ok(layout.shootingStars.length >= 3);
});

test('multi-group layout packs constellations without edges within canvas bounds', () => {
  const layout = computeConstellationLayout([
    {
      id: 'openai',
      label: 'OpenAI',
      motif: 'orbit',
      items: [
        { id: 'm1', label: 'GPT-4o' },
        { id: 'm2', label: 'o3-mini' },
        { id: 'm3', label: 'GPT-4.1' },
      ],
    },
    {
      id: 'anthropic',
      label: 'Anthropic',
      motif: 'orbit',
      items: [
        { id: 'm4', label: 'Claude 4 Sonnet' },
        { id: 'm5', label: 'Claude 4 Opus' },
      ],
    },
    {
      id: 'google',
      label: 'Google',
      motif: 'orbit',
      items: [
        { id: 'm6', label: 'Gemini 2.5 Pro' },
        { id: 'm7', label: 'Gemini 2.5 Flash' },
        { id: 'm8', label: 'Gemini 2.0' },
        { id: 'm9', label: 'Flash Lite' },
      ],
    },
  ]);

  assert.equal(layout.mode, 'multi');
  assert.equal(layout.groups.length, 3);
  assert.equal(layout.ambientEdges.length, 0);
  for (const group of layout.groups) {
    assert.equal(group.edges.length, 0);
    assert.equal(group.addStyle, 'plus-star');
    for (const node of group.nodes) {
      assert.ok(node.x >= 0 && node.x <= layout.width);
      assert.ok(node.y >= 0 && node.y <= layout.height);
    }
  }
});

test('hover card placement clamps cleanly inside viewport edges', () => {
  const leftEdge = computeHoverCardPlacement(12, 120, 1280, 720, 340, 128);
  assert.equal(leftEdge.leftPx, 20);
  assert.equal(leftEdge.anchor, 'below');

  const bottomEdge = computeHoverCardPlacement(1260, 690, 1280, 720, 340, 128);
  assert.equal(bottomEdge.leftPx, 1280 - 340 - 20);
  assert.equal(bottomEdge.anchor, 'above');
});

test('enforceMinNodeSpacing separates overlapping and tightly clamped nodes', async () => {
  const { enforceMinNodeSpacing, MIN_CONSTELLATION_NODE_SPACING_PX } = await import('./constellationLayout');
  const stacked = Array.from({ length: 8 }, (_, i) => ({ id: `n-${i}`, x: 500, y: 300 }));
  const separated = enforceMinNodeSpacing(stacked, MIN_CONSTELLATION_NODE_SPACING_PX, {
    minX: 108,
    maxX: 1172,
    minY: 120,
    maxY: 680,
  });
  for (let i = 0; i < separated.length; i += 1) {
    for (let j = i + 1; j < separated.length; j += 1) {
      const dist = Math.hypot(separated[j].x - separated[i].x, separated[j].y - separated[i].y);
      assert.ok(
        dist >= MIN_CONSTELLATION_NODE_SPACING_PX - 1,
        `expected hard spacing >= ${MIN_CONSTELLATION_NODE_SPACING_PX}, got ${dist}`,
      );
    }
  }
});
