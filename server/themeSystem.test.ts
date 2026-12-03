import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ATAX_FONT_PACKS,
  ATAX_THEMES,
  deriveThemeTokensFromId,
  resolveThemedNodeColor,
} from '../src/theme/ATAXTheme.tsx';
import { findThemeAsset, type DiscoveredThemePack } from './themeAssets.ts';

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
