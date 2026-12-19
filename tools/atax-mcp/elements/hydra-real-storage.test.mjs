import test from 'node:test';
import assert from 'node:assert/strict';
import { LiveGitHydraAdapter, resolveVaultTokenFromEnv } from '../../../server/elements/hydra/adapters.ts';
import { hydraTools } from './hydra-tools.mjs';

const findTool = (name) => hydraTools.find((t) => t.name === name);

test('resolveVaultTokenFromEnv resolves FRNES_KEY_gitlab__<ALIAS>, GITLAB_TOKEN_<ALIAS>, and BACKBLAZE_B2_TOKEN_<ALIAS>', () => {
  assert.equal(
    resolveVaultTokenFromEnv('gitlab', 'TODADJP', { FRNES_KEY_gitlab__TODADJP: 'glpat-frnes-secret' }),
    'glpat-frnes-secret'
  );
  assert.equal(
    resolveVaultTokenFromEnv('gitlab', 'TODADJP', { GITLAB_TOKEN_TODADJP: 'glpat-direct-secret', FRNES_KEY_gitlab__TODADJP: 'glpat-frnes-secret' }),
    'glpat-direct-secret'
  );
  assert.equal(
    resolveVaultTokenFromEnv('backblaze_b2', 'TODADJP', { BACKBLAZE_B2_TOKEN_TODADJP: 'b2-token-secret' }),
    'b2-token-secret'
  );
  assert.equal(
    resolveVaultTokenFromEnv('backblaze_b2', 'TODADJP', { BACKBLAZE_B2_KEY_TODADJP: 'b2-key-secret' }),
    'b2-key-secret'
  );
});

test('LiveGitHydraAdapter supports GitLab REST v4 auto-create, POST create, PUT edit, GET read, and DELETE', async () => {
  let projectExists = false;
  const gitlabFiles = new Map();
  const requests = [];

  const mockFetch = async (url, init = {}) => {
    const method = (init.method || 'GET').toUpperCase();
    requests.push({ method, url: String(url) });
    const parsedUrl = new URL(String(url));

    if (parsedUrl.pathname === '/api/v4/projects/todadjp%2Fatax-hydrive-mirror' && method === 'GET') {
      if (!projectExists) return new Response(JSON.stringify({ message: '404 Project Not Found' }), { status: 404 });
      return new Response(JSON.stringify({ id: 9001, default_branch: 'main' }), { status: 200 });
    }
    if (parsedUrl.pathname === '/api/v4/projects' && method === 'POST') {
      projectExists = true;
      return new Response(JSON.stringify({ id: 9001, default_branch: 'main' }), { status: 201 });
    }
    const fileMatch = /^\/api\/v4\/projects\/9001\/repository\/files\/(.+)$/.exec(parsedUrl.pathname);
    if (fileMatch) {
      const filePath = decodeURIComponent(fileMatch[1]);
      if (method === 'GET') {
        const entry = gitlabFiles.get(filePath);
        if (!entry) return new Response(JSON.stringify({ message: '404 File Not Found' }), { status: 404 });
        return new Response(JSON.stringify({ file_path: filePath, content: entry.content, blob_id: entry.blobId }), { status: 200 });
      }
      if (method === 'POST' || method === 'PUT') {
        const body = JSON.parse(String(init.body || '{}'));
        gitlabFiles.set(filePath, { content: body.content, blobId: `blob_${method}_${gitlabFiles.size + 1}` });
        return new Response(JSON.stringify({ file_path: filePath, branch: body.branch }), { status: method === 'POST' ? 201 : 200 });
      }
      if (method === 'DELETE') {
        if (!gitlabFiles.has(filePath)) return new Response(JSON.stringify({ message: '404' }), { status: 404 });
        gitlabFiles.delete(filePath);
        return new Response('', { status: 204 });
      }
    }
    return new Response('not found', { status: 404 });
  };

  const adapter = new LiveGitHydraAdapter({ FRNES_KEY_gitlab__TODADJP: 'glpat-test-token-123456' }, mockFetch);
  const shard = {
    shardId: 'hsh_mirr_git_gitlab_todadjp',
    role: 'mirror',
    category: 'git',
    provider: 'gitlab',
    providerFamily: 'gitlab',
    accountAlias: 'TODADJP',
    targetNamespace: 'todadjp/atax-hydrive-mirror',
    basePath: '',
    enabled: true,
    writable: true,
    healthStatus: 'healthy',
  };

  // Create (auto-creates project + POSTs file)
  const v1 = await adapter.writeObject({
    shard,
    logicalPath: 'apps/pocket-calc/README.md',
    content: new TextEncoder().encode('# Pocket Calc v1'),
  });
  assert.equal(projectExists, true);
  assert.equal(v1.sizeBytes, 16);
  assert.ok(requests.some((r) => r.method === 'POST' && r.url.includes('/api/v4/projects/9001/repository/files/')));

  // Edit (PUTs updated content in place)
  const v2 = await adapter.writeObject({
    shard,
    logicalPath: 'apps/pocket-calc/README.md',
    content: new TextEncoder().encode('# Pocket Calc v2 updated'),
  });
  assert.notEqual(v2.sha256Checksum, v1.sha256Checksum);
  assert.ok(requests.some((r) => r.method === 'PUT' && r.url.includes('/api/v4/projects/9001/repository/files/')));

  // Read back
  const read = await adapter.readObject(shard, v2.objectKey);
  assert.equal(new TextDecoder().decode(read.content), '# Pocket Calc v2 updated');
  assert.equal(read.sha256Checksum, v2.sha256Checksum);

  // Delete
  const del = await adapter.deleteObject(shard, v2.objectKey);
  assert.equal(del.deleted, true);
});

test('hydraTools performs real GitHub primary + GitLab mirror write, edit propagation, failover read, and sync healing', async () => {
  const githubStore = new Map();
  const gitlabStore = new Map();
  let githubOutage = false;

  const mockFetch = async (url, init = {}) => {
    const method = (init.method || 'GET').toUpperCase();
    const u = new URL(String(url));

    if (u.hostname === 'api.github.com') {
      if (githubOutage) return new Response('service unavailable', { status: 503 });
      const m = /^\/repos\/dinilmusick\/atax-hydrive\/contents\/(.+)$/.exec(u.pathname);
      if (m) {
        const key = m[1].split('/').map(decodeURIComponent).join('/');
        if (method === 'GET') {
          const entry = githubStore.get(key);
          if (!entry) return new Response(JSON.stringify({ message: 'Not Found' }), { status: 404 });
          return new Response(JSON.stringify({ content: entry.content, sha: entry.sha }), { status: 200 });
        }
        if (method === 'PUT') {
          const body = JSON.parse(String(init.body || '{}'));
          const existing = githubStore.get(key);
          if (existing && body.sha !== existing.sha) {
            return new Response(JSON.stringify({ message: 'sha mismatch' }), { status: 409 });
          }
          const nextSha = `gh_sha_${githubStore.size + 1}_${Date.now().toString(36)}`;
          githubStore.set(key, { content: body.content, sha: nextSha });
          return new Response(JSON.stringify({ content: { sha: nextSha }, commit: { sha: `commit_${nextSha}` } }), { status: existing ? 200 : 201 });
        }
      }
    }

    if (u.hostname === 'gitlab.com') {
      if (u.pathname === '/api/v4/projects/todadjp%2Fatax-hydrive-mirror' && method === 'GET') {
        return new Response(JSON.stringify({ id: 42, default_branch: 'main' }), { status: 200 });
      }
      const m = /^\/api\/v4\/projects\/42\/repository\/files\/(.+)$/.exec(u.pathname);
      if (m) {
        const key = decodeURIComponent(m[1]);
        if (method === 'GET') {
          const entry = gitlabStore.get(key);
          if (!entry) return new Response(JSON.stringify({ message: 'Not Found' }), { status: 404 });
          return new Response(JSON.stringify({ file_path: key, content: entry.content, blob_id: entry.blobId }), { status: 200 });
        }
        if (method === 'POST' || method === 'PUT') {
          const body = JSON.parse(String(init.body || '{}'));
          const blobId = `gl_blob_${method}_${gitlabStore.size + 1}`;
          gitlabStore.set(key, { content: body.content, blobId });
          return new Response(JSON.stringify({ file_path: key, commit_id: `gl_commit_${blobId}` }), { status: method === 'POST' ? 201 : 200 });
        }
      }
    }

    return new Response('not found', { status: 404 });
  };

  const assets = [];
  const syncRuns = [];
  const fakeDb = {
    rpc: async (fn) => {
      if (fn === 'atax_mcp_runtime_config_v1') {
        return {
          settings: {},
          accounts: [
            { provider: 'github', alias: 'DINILMUSICK', token: 'ghp_test_github_token_123456' },
            { provider: 'gitlab', alias: 'TODADJP', token: 'glpat-test_gitlab_token_123456' },
          ],
        };
      }
      return null;
    },
    request: async (path, opts = {}) => {
      const method = (opts.method || 'GET').toUpperCase();
      const body = opts.body ? JSON.parse(opts.body) : null;
      if (path.startsWith('hydra_drives')) {
        if (method === 'GET') return [{ drive_id: 'drv_live', owner_subject: 'atax-operator', name: 'Primary Hydrive', status: 'healthy' }];
        return [];
      }
      if (path.startsWith('hydra_shards')) {
        return [
          {
            shard_id: 'hsh_prim_git',
            drive_id: 'drv_live',
            layout_id: 'drv_live_primary',
            owner_subject: 'atax-operator',
            role: 'primary',
            category: 'git',
            provider: 'github',
            provider_family: 'github',
            account_alias: 'DINILMUSICK',
            target_namespace: 'dinilmusick/atax-hydrive',
            base_path: '',
            enabled: true,
            writable: true,
            health_status: 'healthy',
            priority: 10,
          },
          {
            shard_id: 'hsh_mirr_git',
            drive_id: 'drv_live',
            layout_id: 'drv_live_mirror',
            owner_subject: 'atax-operator',
            role: 'mirror',
            category: 'git',
            provider: 'gitlab',
            provider_family: 'gitlab',
            account_alias: 'TODADJP',
            target_namespace: 'todadjp/atax-hydrive-mirror',
            base_path: '',
            enabled: true,
            writable: true,
            health_status: 'healthy',
            priority: 10,
          },
        ];
      }
      if (path.startsWith('hydra_assets')) {
        if (method === 'GET') {
          const lpMatch = /logical_path=eq\.([^&]+)/.exec(path);
          if (lpMatch) {
            const target = decodeURIComponent(lpMatch[1]);
            return assets.filter((a) => a.logical_path === target && a.protection_status !== 'tombstoned');
          }
          return assets.filter((a) => a.protection_status !== 'tombstoned');
        }
        if (method === 'POST') {
          assets.push({ ...body });
          return [body];
        }
        if (method === 'PATCH') {
          const idMatch = /asset_id=eq\.([^&]+)/.exec(path);
          const id = idMatch ? decodeURIComponent(idMatch[1]) : null;
          const idx = assets.findIndex((a) => a.asset_id === id);
          if (idx >= 0) assets[idx] = { ...assets[idx], ...body };
          return idx >= 0 ? [assets[idx]] : [];
        }
      }
      if (path.startsWith('hydra_sync_runs') && method === 'POST') {
        syncRuns.push(body);
        return [body];
      }
      return [];
    },
  };

  const ctx = { env: {}, fetcher: mockFetch };
  const principal = { id: 'atax-operator' };
  const writeTool = findTool('atax_hydra_asset_write');
  const readTool = findTool('atax_hydra_asset_read');
  const syncTool = findTool('atax_hydra_sync');

  // 1. Create v1 -> written to GitHub primary AND replicated to GitLab mirror
  const w1 = await writeTool.invoke(
    { logical_path: 'apps/pocket-calc/spec.md', content: 'Pocket Calc v1', mime_type: 'text/markdown' },
    fakeDb,
    principal,
    ctx
  );
  assert.equal(w1.ok, true);
  assert.equal(w1.isEdit, false);
  assert.equal(w1.version, 1);
  assert.equal(w1.protectionStatus, 'protected');
  assert.equal(w1.primaryShard.written, true);
  assert.equal(w1.mirrorShard.replicated, true);
  assert.equal(assets.length, 1);

  // 2. Edit v2 at same logical_path -> reuses assetId, increments version, updates GitHub primary AND propagates to GitLab mirror
  const w2 = await writeTool.invoke(
    { logical_path: 'apps/pocket-calc/spec.md', content: 'Pocket Calc v2 (edited)', mime_type: 'text/markdown' },
    fakeDb,
    principal,
    ctx
  );
  assert.equal(w2.ok, true);
  assert.equal(w2.isEdit, true);
  assert.equal(w2.assetId, w1.assetId);
  assert.equal(w2.version, 2);
  assert.equal(w2.protectionStatus, 'protected');
  assert.equal(w2.primaryShard.written, true);
  assert.equal(w2.mirrorShard.replicated, true);
  assert.equal(assets.length, 1);

  // 3. Read back from primary
  const r1 = await readTool.invoke({ logical_path: 'apps/pocket-calc/spec.md' }, fakeDb, principal, ctx);
  assert.equal(r1.readSource, 'primary');
  assert.equal(r1.checksumVerified, true);
  assert.equal(r1.content, 'Pocket Calc v2 (edited)');

  // 4. Simulate GitHub primary outage -> read fails over seamlessly to GitLab mirror with v2 edit!
  githubOutage = true;
  const r2 = await readTool.invoke({ logical_path: 'apps/pocket-calc/spec.md' }, fakeDb, principal, ctx);
  assert.equal(r2.readSource, 'mirror_failover');
  assert.equal(r2.checksumVerified, true);
  assert.equal(r2.content, 'Pocket Calc v2 (edited)');
  githubOutage = false;

  // 5. Simulate mirror drift -> atax_hydra_sync detects drift and heals mirror from primary!
  gitlabStore.clear();
  const s1 = await syncTool.invoke({ trigger_type: 'manual' }, fakeDb, principal, ctx);
  assert.equal(s1.ok, true);
  assert.equal(s1.assetsScanned, 1);
  assert.equal(s1.assetsReplicated, 1);
  assert.equal(s1.assetsFailed, 0);
  assert.equal(syncRuns.length, 1);
  assert.equal(syncRuns[0].assets_replicated, 1);
});
