import test from 'node:test';
import assert from 'node:assert/strict';
import { validateThemeAssetPath, discoverThemePacks } from './themeAssets.ts';

test('theme asset paths use canonical theme/mode/element naming', () => {
  assert.equal(
    validateThemeAssetPath('theme-packs/aurelkeep/dark/nodes/vision.body.png'),
    'theme-packs/aurelkeep/dark/nodes/vision.body.png'
  );
  assert.equal(
    validateThemeAssetPath('theme-packs/hexcraft/light/icons/vision.sprite.webp'),
    'theme-packs/hexcraft/light/icons/vision.sprite.webp'
  );
  assert.throws(
    () => validateThemeAssetPath('theme-packs/aurelkeep/dark/nodes/vision.json'),
    /Invalid theme asset path/
  );
  assert.throws(
    () => validateThemeAssetPath('../secret.png'),
    /Invalid theme asset path/
  );
});

test('theme discovery maps canonical filenames without a mapping manifest', async () => {
  const requests: string[] = [];
  const fetcher: typeof fetch = async (input, init) => {
    const url = String(input);
    requests.push(url);
    if (url.endsWith('/storage/v1/bucket/atax-theme-packs')) {
      return new Response(JSON.stringify({ id: 'atax-theme-packs' }), { status: 200 });
    }
    if (url.endsWith('/storage/v1/object/list/atax-theme-packs')) {
      const body = JSON.parse(String(init?.body || '{}')) as { prefix?: string };
      const prefix = body.prefix || '';
      if (prefix === 'theme-packs/') {
        return new Response(JSON.stringify([
          { name: 'aurelkeep', id: null },
          { name: 'hexcraft', id: null },
        ]), { status: 200 });
      }
      if (prefix === 'theme-packs/aurelkeep/') {
        return new Response(JSON.stringify([
          { name: 'dark', id: null },
        ]), { status: 200 });
      }
      if (prefix === 'theme-packs/aurelkeep/dark/') {
        return new Response(JSON.stringify([
          { name: 'nodes', id: null },
          { name: 'icons', id: null },
        ]), { status: 200 });
      }
      if (prefix === 'theme-packs/aurelkeep/dark/nodes/') {
        return new Response(JSON.stringify([
          { name: 'vision.body.png', id: 'file-1', metadata: { mimetype: 'image/png', size: 100 } },
        ]), { status: 200 });
      }
      if (prefix === 'theme-packs/aurelkeep/dark/icons/') {
        return new Response(JSON.stringify([
          { name: 'vision.sprite.png', id: 'file-2', metadata: { mimetype: 'image/png', size: 200 } },
        ]), { status: 200 });
      }
      return new Response(JSON.stringify([]), { status: 200 });
    }
    throw new Error(`Unexpected request: ${url}`);
  };

  const themes = await discoverThemePacks(
    { ATAX_SUPABASE_URL: 'https://example.supabase.co', ATAX_SUPABASE_SECRET_KEY: 'test-secret-key-1234567890' },
    fetcher
  );

  assert.equal(themes.length, 1);
  assert.equal(themes[0].id, 'aurelkeep');
  assert.deepEqual(themes[0].modes, ['dark']);
  assert.equal(themes[0].assets[0].kind, 'node-body');
  assert.equal(themes[0].assets[0].role, 'vision');
  assert.ok(requests.some((url) => url.includes('/object/list/atax-theme-packs')));
});
