import assert from 'node:assert/strict';
import test from 'node:test';
import { createHydraRouteRuntime, dispatchHydraRequest } from './elements/hydra/routes.ts';
import { createTerraRouteRuntime, dispatchTerraRequest } from './elements/terra/routes.ts';

test('HYDRA topology hydrates real folders from persisted assets, excludes backup paths, and never fabricates folders', async () => {
  const emptyRuntime = createHydraRouteRuntime({}, {
    authenticate: async () => ({ authenticated: true, ownerSubject: 'owner-empty-htf', authMethod: 'internal' }),
    service: {
      getOverview: async () => ({ shards: [], folders: [] }),
      listAssets: async () => ({ assets: [] }),
    } as any,
  });

  const emptyRes = await dispatchHydraRequest(
    new Request('https://atax.local/api/hydra/topology', { method: 'GET' }),
    emptyRuntime
  );
  assert.ok(emptyRes);
  assert.equal(emptyRes.status, 200);
  const emptyTopology = emptyRes.body.topology as any;
  assert.equal(emptyTopology.folders.length, 0);
  assert.equal(emptyTopology.summary.totalFolders, 0);

  const liveRuntime = createHydraRouteRuntime({}, {
    authenticate: async () => ({ authenticated: true, ownerSubject: 'owner-live-htf', authMethod: 'internal' }),
    service: {
      getOverview: async () => ({
        shards: [
          {
            shardId: 'sh-gh-1',
            provider: 'github',
            accountAlias: 'DINILMUSICK',
            targetNamespace: 'dinilmusick',
            label: 'GitHub DINILMUSICK',
          },
          {
            shardId: 'sh-gl-1',
            provider: 'gitlab',
            accountAlias: 'THESHROOMROOM',
            targetNamespace: 'theshroomroom',
            label: 'GitLab THESHROOMROOM',
          },
        ],
        folders: [],
      }),
      listAssets: async () => ({
        assets: [
          {
            assetId: 'a-1',
            folderPath: '/git/DINILMUSICK',
            logicalPath: '/git/DINILMUSICK/ATAX',
            primaryShardId: 'sh-gh-1',
            mirrorShardIds: ['sh-gl-1'],
            updatedAt: '2026-12-28T00:00:00Z',
          },
          {
            assetId: 'a-2',
            folderPath: '/git/THESHROOMROOM',
            logicalPath: '/git/THESHROOMROOM/ataverse-cloud',
            primaryShardId: 'sh-gl-1',
            mirrorShardIds: [],
            updatedAt: '2026-12-28T00:00:00Z',
          },
          {
            assetId: 'a-backup',
            folderPath: '/_hydra_intra_backup/snap-1',
            logicalPath: '/_hydra_intra_backup/snap-1/state.json',
            primaryShardId: 'sh-gh-1',
            mirrorShardIds: [],
            updatedAt: '2026-12-28T00:00:00Z',
          },
        ],
      }),
    } as any,
  });

  const liveRes = await dispatchHydraRequest(
    new Request('https://atax.local/api/hydra/topology', { method: 'GET' }),
    liveRuntime
  );
  assert.ok(liveRes);
  assert.equal(liveRes.status, 200);
  const liveTopology = liveRes.body.topology as any;
  assert.equal(liveTopology.summary.totalFolders, 2);
  assert.deepEqual(
    liveTopology.folders.map((f: any) => f.folder.name),
    ['/git/DINILMUSICK', '/git/THESHROOMROOM']
  );
});

test('TERRA CLI propagates stdout/stderr/exitCode, exposes links without manufacturing URLs, and returns 404 for missing burrow', async () => {
  const runtime = createTerraRouteRuntime({});
  const originHeaders = {
    'content-type': 'application/json',
    origin: 'https://atax.local',
    host: 'atax.local',
  };

  const createWithUrl = await dispatchTerraRequest(
    new Request('https://atax.local/api/terra/burrows', {
      method: 'POST',
      headers: originHeaders,
      body: JSON.stringify({
        name: 'THETA Engine',
        slug: 'theta-engine',
        appUrl: 'https://theta-engine.pages.dev',
        coreRepoUrl: 'https://github.com/dinilmusick/Theta-Engine',
        uiEnabled: true,
      }),
    }),
    runtime
  );
  assert.ok(createWithUrl);
  assert.equal(createWithUrl.status, 201);
  const burrowId = ((createWithUrl.body as any).burrow as any).id as string;

  const helpRes = await dispatchTerraRequest(
    new Request(`https://atax.local/api/terra/burrows/${encodeURIComponent(burrowId)}/exec`, {
      method: 'POST',
      headers: originHeaders,
      body: JSON.stringify({ command: 'help' }),
    }),
    runtime
  );
  assert.ok(helpRes);
  assert.equal(helpRes.status, 200);
  const helpBody = helpRes.body as any;
  assert.equal(helpBody.ok, true);
  assert.equal(helpBody.exitCode, 0);
  assert.match(helpBody.stdout, /Burrow CLI/);
  assert.match(helpBody.stdout, /links/);
  assert.equal(helpBody.stderr, '');

  const linksRes = await dispatchTerraRequest(
    new Request(`https://atax.local/api/terra/burrows/${encodeURIComponent(burrowId)}/exec`, {
      method: 'POST',
      headers: originHeaders,
      body: JSON.stringify({ command: 'links' }),
    }),
    runtime
  );
  assert.ok(linksRes);
  assert.equal(linksRes.status, 200);
  const linksBody = linksRes.body as any;
  assert.equal(linksBody.exitCode, 0);
  assert.match(linksBody.stdout, /https:\/\/theta-engine\.pages\.dev/);
  assert.match(linksBody.stdout, /https:\/\/github\.com\/dinilmusick\/Theta-Engine/);

  const unknownRes = await dispatchTerraRequest(
    new Request(`https://atax.local/api/terra/burrows/${encodeURIComponent(burrowId)}/exec`, {
      method: 'POST',
      headers: originHeaders,
      body: JSON.stringify({ command: 'does_not_exist_cmd' }),
    }),
    runtime
  );
  assert.ok(unknownRes);
  assert.equal(unknownRes.status, 200);
  const unknownBody = unknownRes.body as any;
  assert.equal(unknownBody.ok, false);
  assert.equal(unknownBody.exitCode, 127);
  assert.equal(unknownBody.stdout, '');
  assert.match(unknownBody.stderr, /Unknown command/);

  const missingRes = await dispatchTerraRequest(
    new Request('https://atax.local/api/terra/burrows/missing-burrow-id/exec', {
      method: 'POST',
      headers: originHeaders,
      body: JSON.stringify({ command: 'help' }),
    }),
    runtime
  );
  assert.ok(missingRes);
  assert.equal(missingRes.status, 404);
});
