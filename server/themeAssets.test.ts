import test from 'node:test';
import assert from 'node:assert/strict';
import {
  THEME_ASSET_MAX_BYTES,
  discoverThemePacks,
  downloadThemeAsset,
  ensureThemePackBucket,
  validateThemeAssetPath,
} from './themeAssets.ts';

const TEST_ENV = {
  ATAX_SUPABASE_URL: 'https://example.supabase.co',
  ATAX_SUPABASE_SECRET_KEY: 'fixture_key_0123456789',
};

test('theme asset paths use canonical theme/mode/element naming and reject traversal or invalid extensions', () => {
  assert.equal(
    validateThemeAssetPath('theme-packs/aurelkeep/dark/nodes/vision.body.png'),
    'theme-packs/aurelkeep/dark/nodes/vision.body.png'
  );
  assert.equal(
    validateThemeAssetPath('theme-packs/hexcraft/light/icons/vision.sprite.webp'),
    'theme-packs/hexcraft/light/icons/vision.sprite.webp'
  );
  assert.equal(
    validateThemeAssetPath('theme-packs/obsidian-forge/dark/ui/toolbar.svg'),
    'theme-packs/obsidian-forge/dark/ui/toolbar.svg'
  );
  assert.equal(
    validateThemeAssetPath('theme-packs/obsidian-forge/dark/ui/tile.body.png'),
    'theme-packs/obsidian-forge/dark/ui/tile.body.png'
  );
  assert.equal(
    validateThemeAssetPath('theme-packs/obsidian-forge/dark/fonts/display.woff2'),
    'theme-packs/obsidian-forge/dark/fonts/display.woff2'
  );
  assert.throws(
    () => validateThemeAssetPath('theme-packs/aurelkeep/dark/nodes/vision.json'),
    /Invalid theme asset path/
  );
  assert.throws(
    () => validateThemeAssetPath('../secret.png'),
    /Invalid theme asset path/
  );
  assert.throws(
    () => validateThemeAssetPath('theme-packs/aurelkeep/dark/nodes/%2e%2e/secret.png'),
    /Invalid theme asset path/
  );
  assert.throws(
    () => validateThemeAssetPath('theme-packs/aurelkeep/dark/nodes/vision.png'),
    /Invalid theme asset path/
  );
});

test('ensureThemePackBucket creates a private bucket with size and MIME limits when missing', async () => {
  let createdBody: Record<string, unknown> | null = null;
  const fetcher: typeof fetch = async (input, init) => {
    const url = String(input);
    if (url.endsWith('/storage/v1/bucket/atax-theme-packs') && init?.method === 'GET') {
      return new Response('Not found', { status: 404 });
    }
    if (url.endsWith('/storage/v1/bucket') && init?.method === 'POST') {
      createdBody = JSON.parse(String(init.body || '{}')) as Record<string, unknown>;
      return new Response(JSON.stringify({ name: 'atax-theme-packs' }), { status: 200 });
    }
    throw new Error(`Unexpected request: ${url}`);
  };

  await ensureThemePackBucket(TEST_ENV, fetcher);
  assert.ok(createdBody);
  assert.equal((createdBody as Record<string, unknown>).id, 'atax-theme-packs');
  assert.equal((createdBody as Record<string, unknown>).public, false);
  assert.equal((createdBody as Record<string, unknown>).file_size_limit, THEME_ASSET_MAX_BYTES);
  assert.ok(Array.isArray((createdBody as Record<string, unknown>).allowed_mime_types));
});

test('theme discovery maps canonical filenames without a mapping manifest, including arbitrary packs', async () => {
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
          { name: 'obsidian-forge', id: null },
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
      if (prefix === 'theme-packs/obsidian-forge/') {
        return new Response(JSON.stringify([
          { name: 'light', id: null },
          { name: 'dark', id: null },
        ]), { status: 200 });
      }
      if (prefix === 'theme-packs/obsidian-forge/light/') {
        return new Response(JSON.stringify([
          { name: 'ui', id: null },
          { name: 'fonts', id: null },
        ]), { status: 200 });
      }
      if (prefix === 'theme-packs/obsidian-forge/light/ui/') {
        return new Response(JSON.stringify([
          { name: 'toolbar.webp', id: 'file-3', metadata: { mimetype: 'image/webp', size: 512 } },
          { name: 'tile.body.png', id: 'file-3b', metadata: { mimetype: 'image/png', size: 512 } },
        ]), { status: 200 });
      }
      if (prefix === 'theme-packs/obsidian-forge/light/fonts/') {
        return new Response(JSON.stringify([
          { name: 'display.woff2', id: 'file-3f', metadata: { mimetype: 'font/woff2', size: 1024 } },
        ]), { status: 200 });
      }
      if (prefix === 'theme-packs/obsidian-forge/dark/') {
        return new Response(JSON.stringify([
          { name: 'nodes', id: null },
        ]), { status: 200 });
      }
      if (prefix === 'theme-packs/obsidian-forge/dark/nodes/') {
        return new Response(JSON.stringify([
          { name: 'goal.body.png', id: 'file-4', metadata: { mimetype: 'image/png', size: 1024 } },
        ]), { status: 200 });
      }
      return new Response(JSON.stringify([]), { status: 200 });
    }
    throw new Error(`Unexpected request: ${url}`);
  };

  const themes = await discoverThemePacks(TEST_ENV, fetcher);

  assert.equal(themes.length, 2);
  assert.equal(themes[0].id, 'aurelkeep');
  assert.deepEqual(themes[0].modes, ['dark']);
  assert.equal(themes[0].assets[0].kind, 'node-body');
  assert.equal(themes[0].assets[0].role, 'vision');
  assert.equal(themes[0].assets[0].url, '/api/theme-assets/theme-packs/aurelkeep/dark/nodes/vision.body.png');

  assert.equal(themes[1].id, 'obsidian-forge');
  assert.equal(themes[1].label, 'Obsidian Forge');
  assert.deepEqual(themes[1].modes, ['light', 'dark']);
  assert.equal(themes[1].assets[0].kind, 'ui');
  assert.equal(themes[1].assets[0].role, 'toolbar');
  assert.equal(themes[1].assets[1].kind, 'ui');
  assert.equal(themes[1].assets[1].role, 'tile');
  assert.equal(themes[1].assets[2].kind, 'font');
  assert.equal(themes[1].assets[2].role, 'display');
  assert.equal(themes[1].assets[3].kind, 'node-body');
  assert.ok(requests.some((url) => url.includes('/object/list/atax-theme-packs')));
});

test('downloadThemeAsset proxies private storage objects with server auth and enforces size/MIME limits', async () => {
  const fetcher: typeof fetch = async (input, init) => {
    const headers = new Headers(init?.headers);
    assert.equal(headers.get('apikey'), TEST_ENV.ATAX_SUPABASE_SECRET_KEY);
    assert.equal(headers.get('authorization'), `Bearer ${TEST_ENV.ATAX_SUPABASE_SECRET_KEY}`);
    const url = String(input);
    if (url.endsWith('/object/atax-theme-packs/theme-packs/aurelkeep/dark/nodes/vision.body.png')) {
      return new Response(new Uint8Array([1, 2, 3]), {
        status: 200,
        headers: { 'content-type': 'image/png', 'content-length': '3' },
      });
    }
    if (url.endsWith('/object/atax-theme-packs/theme-packs/aurelkeep/dark/nodes/huge.body.png')) {
      return new Response(new Uint8Array([1]), {
        status: 200,
        headers: { 'content-type': 'image/png', 'content-length': String(THEME_ASSET_MAX_BYTES + 1) },
      });
    }
    if (url.endsWith('/object/atax-theme-packs/theme-packs/aurelkeep/dark/nodes/badmime.body.png')) {
      return new Response('not an image', {
        status: 200,
        headers: { 'content-type': 'text/html' },
      });
    }
    return new Response('Not found', { status: 404 });
  };

  const okRes = await downloadThemeAsset(TEST_ENV, fetcher, 'theme-packs/aurelkeep/dark/nodes/vision.body.png');
  assert.equal(okRes.status, 200);
  assert.equal(okRes.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(okRes.headers.get('content-type'), 'image/png');

  const hugeRes = await downloadThemeAsset(TEST_ENV, fetcher, 'theme-packs/aurelkeep/dark/nodes/huge.body.png');
  assert.equal(hugeRes.status, 413);

  const badMimeRes = await downloadThemeAsset(TEST_ENV, fetcher, 'theme-packs/aurelkeep/dark/nodes/badmime.body.png');
  assert.equal(badMimeRes.status, 415);

  const missingRes = await downloadThemeAsset(TEST_ENV, fetcher, 'theme-packs/aurelkeep/dark/nodes/missing.body.png');
  assert.equal(missingRes.status, 404);
});
