import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ATAX_FONT_PACKS,
  ATAX_THEMES,
  applyModeToTheme,
  deriveThemeTokensFromId,
  resolveThemedNodeColor,
  type ATAXThemeTokens,
} from '../src/theme/ATAXTheme.tsx';
import {
  getContrastRatio,
  getHueDistanceDegrees,
  MAX_THEME_SATURATION,
  parseColorToHsl,
} from '../src/theme/themeColors.ts';
import {
  getHandleColor,
  HANDLE_ROLE_COLORS,
  PORT_TYPE_HANDLE_COLORS,
  WORKFLOW_ASPECT_COLORS,
} from '../src/utils/handleColors.ts';
import { findThemeAsset, type DiscoveredThemePack } from './themeAssets.ts';

function assertAllTokensPastelAndLegible(tokens: ATAXThemeTokens, label: string) {
  const colorFields: Array<keyof ATAXThemeTokens> = [
    'canvas',
    'canvasPanel',
    'canvasPanelStrong',
    'grid',
    'text',
    'textMuted',
    'nodeText',
    'nodeMuted',
    'nodeBorder',
    'nodeBorderSelected',
    'edge',
    'edgeSelected',
    'handle',
    'handleBorder',
    'accent',
    'accentSoft',
    'nodeSystem',
    'nodeSubsystem',
    'nodeBranching',
    'nodeObject',
    'nodeEval',
    'nodeCapability',
    'nodeScript',
    'nodeAnnotation',
  ];

  for (const field of colorFields) {
    const val = tokens[field];
    const hsl = parseColorToHsl(val);
    assert.ok(hsl, `${label}.${field} should parse to HSL (${val})`);
    assert.ok(
      hsl.s <= MAX_THEME_SATURATION + 0.5,
      `${label}.${field} saturation (${hsl.s}%) exceeds pastel max (${MAX_THEME_SATURATION}%): ${val}`
    );
  }

  const canvasHsl = parseColorToHsl(tokens.canvas)!;
  const textHsl = parseColorToHsl(tokens.text)!;
  const nodeBgHsl = parseColorToHsl(tokens.nodeSystem)!;
  const nodeTextHsl = parseColorToHsl(tokens.nodeText)!;

  const canvasDist = getHueDistanceDegrees(canvasHsl.h, textHsl.h);
  const nodeDist = getHueDistanceDegrees(nodeBgHsl.h, nodeTextHsl.h);
  assert.ok(
    canvasDist >= 155 && canvasDist <= 185,
    `${label} text hue (${textHsl.h}) should be near-opposite canvas hue (${canvasHsl.h}), distance=${canvasDist}`
  );
  assert.ok(
    nodeDist >= 155 && nodeDist <= 185,
    `${label} nodeText hue (${nodeTextHsl.h}) should be near-opposite nodeSystem hue (${nodeBgHsl.h}), distance=${nodeDist}`
  );

  assert.ok(
    getContrastRatio(tokens.text, tokens.canvas) >= 4.5,
    `${label} text contrast against canvas must be >= 4.5`
  );
  assert.ok(
    getContrastRatio(tokens.nodeText, tokens.nodeSystem) >= 4.5,
    `${label} nodeText contrast against nodeSystem must be >= 4.5`
  );
  assert.ok(
    getContrastRatio(tokens.nodeText, tokens.canvasPanelStrong) >= 4.5,
    `${label} nodeText contrast against canvasPanelStrong (tiles) must be >= 4.5`
  );
}

test('bundled themes and font packs define standardized display, body, and mono fonts', () => {
  for (const key of ['aurelkeep', 'hexcraft'] as const) {
    const theme = ATAX_THEMES[key];
    assert.ok(theme, `Missing bundled theme ${key}`);
    assert.ok(theme.fontPack.display.length > 0);
    assert.ok(theme.fontPack.body.length > 0);
    assert.ok(theme.fontPack.mono.length > 0);
    assert.match(theme.fontPack.googleFontsUrl, /^https:\/\/fonts\.googleapis\.com\/css2\?/);
    assert.equal(theme.tokens.fontDisplay, theme.fontPack.display);
    assert.equal(theme.tokens.fontBody, theme.fontPack.body);
    assert.equal(theme.tokens.fontMono, theme.fontPack.mono);
  }
  assert.notEqual(ATAX_FONT_PACKS.aurelkeep.display, ATAX_FONT_PACKS.hexcraft.display);
});

test('all bundled and derived themes obey pastel saturation clamp and opposite-wheel text contrast in both light and dark modes', () => {
  for (const key of ['aurelkeep', 'hexcraft'] as const) {
    const base = ATAX_THEMES[key];
    assertAllTokensPastelAndLegible(applyModeToTheme(base, 'dark').tokens, `${key}:dark`);
    assertAllTokensPastelAndLegible(applyModeToTheme(base, 'light').tokens, `${key}:light`);
  }

  for (const derivedId of ['obsidian-forge', 'aurora-lattice', 'verdant-citadel', 'crimson-archive']) {
    assertAllTokensPastelAndLegible(deriveThemeTokensFromId(derivedId, 'dark'), `${derivedId}:dark`);
    assertAllTokensPastelAndLegible(deriveThemeTokensFromId(derivedId, 'light'), `${derivedId}:light`);
  }
});

test('deriveThemeTokensFromId generates deterministic light and dark tokens and font packs for arbitrary themes', () => {
  const darkA = deriveThemeTokensFromId('obsidian-forge', 'dark');
  const darkB = deriveThemeTokensFromId('obsidian-forge', 'dark');
  const lightA = deriveThemeTokensFromId('obsidian-forge', 'light');
  const other = deriveThemeTokensFromId('aurora-lattice', 'dark');

  assert.deepEqual(darkA, darkB);
  assert.notEqual(darkA.canvas, lightA.canvas);
  assert.notEqual(darkA.text, lightA.text);
  assert.notEqual(darkA.canvas, other.canvas);
  assert.equal(darkA.fontDisplay, lightA.fontDisplay);
  assert.equal(darkA.fontBody, lightA.fontBody);
  assert.equal(darkA.fontMono, lightA.fontMono);
});

test('handle colors are distinct per handle type and obey pastel saturation limit', () => {
  const allColors = [
    ...Object.values(PORT_TYPE_HANDLE_COLORS),
    ...Object.values(WORKFLOW_ASPECT_COLORS),
    ...Object.values(HANDLE_ROLE_COLORS),
  ];
  for (const hex of allColors) {
    const hsl = parseColorToHsl(hex);
    assert.ok(hsl && hsl.s <= MAX_THEME_SATURATION + 0.5, `Handle color ${hex} exceeds pastel saturation`);
  }

  const capColor = getHandleColor({ handleId: 'in-cap:capabilities' });
  const ctxColor = getHandleColor({ handleId: 'in-ctx:context' });
  const strColor = getHandleColor({ handleId: 'out-typed:string', dataType: 'string' });
  const jsonColor = getHandleColor({ handleId: 'out-typed:json', dataType: 'json' });
  const topColor = getHandleColor({ handleId: 't-top' });
  const rightColor = getHandleColor({ handleId: 's-right' });

  assert.equal(new Set([capColor, ctxColor, strColor, jsonColor, topColor, rightColor]).size, 6);
});

test('resolveThemedNodeColor respects custom overrides and maps legacy defaults to theme tokens', () => {
  assert.equal(resolveThemedNodeColor('#1D1411', '#1D1411', '#30261D'), '#30261D');
  assert.equal(resolveThemedNodeColor(undefined, '#1D1411', '#30261D'), '#30261D');
  assert.equal(resolveThemedNodeColor('#2563EB', '#1D1411', '#30261D'), '#2563EB');
});

test('findThemeAsset resolves mode-scoped node-body, ui, icon, and font assets', () => {
  const pack: DiscoveredThemePack = {
    id: 'obsidian-forge',
    label: 'Obsidian Forge',
    modes: ['light', 'dark'],
    assets: [
      {
        path: 'theme-packs/obsidian-forge/dark/nodes/vision.body.png',
        mode: 'dark',
        kind: 'node-body',
        role: 'vision',
        url: '/api/theme-assets/theme-packs/obsidian-forge/dark/nodes/vision.body.png',
        contentType: 'image/png',
        size: 120,
      },
      {
        path: 'theme-packs/obsidian-forge/dark/ui/tile.body.png',
        mode: 'dark',
        kind: 'ui',
        role: 'tile',
        url: '/api/theme-assets/theme-packs/obsidian-forge/dark/ui/tile.body.png',
        contentType: 'image/png',
        size: 120,
      },
      {
        path: 'theme-packs/obsidian-forge/dark/fonts/display.woff2',
        mode: 'dark',
        kind: 'font',
        role: 'display',
        url: '/api/theme-assets/theme-packs/obsidian-forge/dark/fonts/display.woff2',
        contentType: 'font/woff2',
        size: 1200,
      },
    ],
  };

  assert.equal(findThemeAsset(pack, 'dark', 'node-body', 'vision')?.role, 'vision');
  assert.equal(findThemeAsset(pack, 'dark', 'ui', 'tile')?.role, 'tile');
  assert.equal(findThemeAsset(pack, 'dark', 'font', 'display')?.role, 'display');
  assert.equal(findThemeAsset(pack, 'light', 'font', 'display'), null);
});

test('bundled and derived themes provide unique node-body assets per node type and distinct per-graph canvas backdrops', () => {
  const concreteNodeBodyRoles = [
    'vision',
    'goal',
    'agent_task',
    'human_task',
    'system',
    'subsystem',
    'capability',
    'capability_aspect',
    'sub_workflow',
    'multi_in_single_out',
    'single_in_multi_out',
    'fan_out',
    'object_variable',
    'field_break',
    'eval_node',
    'attached_capability',
    'script_node',
    'task_checklist',
  ] as const;

  const candidateThemes = [
    ATAX_THEMES.aurelkeep,
    ATAX_THEMES.hexcraft,
    {
      ...ATAX_THEMES.aurelkeep,
      id: 'obsidian-forge',
      label: 'Obsidian Forge',
      isDerived: true,
    },
  ];

  for (const base of candidateThemes) {
    for (const mode of ['dark', 'light'] as const) {
      const themed = applyModeToTheme(base, mode);
      const assets = themed.assetUrls || {};
      assert.ok(assets['node-body:default'], `${base.id}:${mode} must define node-body:default`);

      const concreteUrls = concreteNodeBodyRoles.map((role) => {
        const url = assets[`node-body:${role}`];
        assert.ok(url, `${base.id}:${mode} must define node-body:${role}`);
        return url;
      });
      assert.equal(
        new Set(concreteUrls).size,
        concreteNodeBodyRoles.length,
        `${base.id}:${mode} must have strictly unique assets for all ${concreteNodeBodyRoles.length} concrete node-body roles`
      );

      for (const uiRole of ['ui:canvas', 'ui:canvas_visions', 'ui:canvas_systems', 'ui:canvas_workflows'] as const) {
        assert.ok(assets[uiRole], `${base.id}:${mode} must define ${uiRole}`);
      }
      assert.equal(
        new Set([
          assets['ui:canvas_visions'],
          assets['ui:canvas_systems'],
          assets['ui:canvas_workflows'],
        ]).size,
        3,
        `${base.id}:${mode} graph canvas backgrounds must be distinct`
      );
    }
  }
});

