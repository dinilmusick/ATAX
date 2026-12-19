import test from 'node:test';
import assert from 'node:assert/strict';
import {
  FERNA_PROVIDER_CATALOG,
  FERNA_SHARD_CATEGORIES,
  calculateFurnaceUsage,
  mapVaultProviderToFernaProviders,
  normalizeFernaProvider,
  validateFernaShardInput,
  validateFurnaceInput,
} from '../../../shared/elements/ferna/contract.mjs';
import { FernaService, InMemoryFernaRepository } from './service.ts';
import { dispatchFernaRequest } from './routes.ts';

test('Ferna contract validates Furnaces, swappable repos, and CI/Container/Worker shards', () => {
  assert.deepEqual([...FERNA_SHARD_CATEGORIES], ['ci', 'container', 'worker']);
  assert.equal(validateFurnaceInput({ name: 'Node/TS Furnace' }).ok, true);
  assert.equal(validateFurnaceInput({ name: '' }).ok, false);

  assert.equal(normalizeFernaProvider('github', 'ci'), 'github_actions');
  assert.equal(normalizeFernaProvider('github', 'container'), 'codespaces');
  assert.equal(normalizeFernaProvider('docker', 'container'), 'docker');

  const githubMatches = mapVaultProviderToFernaProviders('github');
  assert.ok(githubMatches.some((p) => p.id === 'github_actions'));
  assert.ok(githubMatches.some((p) => p.id === 'codespaces'));
  assert.equal(FERNA_PROVIDER_CATALOG.docker.supportsDualUse, true);

  assert.equal(validateFernaShardInput({ category: 'ci', provider: 'github_actions' }).ok, true);
  assert.equal(validateFernaShardInput({ category: 'ci', provider: 'docker' }).ok, false);
  assert.equal(validateFernaShardInput({ category: 'worker', provider: 'atax_remote' }).ok, false);
  assert.equal(
    validateFernaShardInput({ category: 'worker', provider: 'atax_remote', remoteWorkerId: 'mac-mini-1' }).ok,
    true
  );
});

test('FernaService supports creating Furnaces, swapping repos, attaching shards, and computing usage', async () => {
  const repo = new InMemoryFernaRepository();
  const service = new FernaService({
    repo,
    listConsolidatedAccounts: async () => [
      {
        id: 'acc_gh:github_actions',
        source: 'vault',
        vaultProvider: 'github',
        fernaProvider: 'github_actions',
        providerLabel: 'GitHub Actions',
        category: 'ci',
        alias: 'DINILMUSICK',
        enabled: true,
        supportsDualUse: true,
      },
    ],
  });

  const furnace = await service.createFurnace({
    name: 'TypeScript App Furnace',
    stackProfile: 'node_ts',
    attachedRepoUrl: 'https://github.com/dinilmusick/app-one',
  });
  assert.equal(furnace.language, 'TypeScript');
  assert.equal(furnace.attachedRepoUrl, 'https://github.com/dinilmusick/app-one');

  // Swap repo freely without recreating Furnace
  const swapped = await service.updateFurnace(furnace.id, {
    attachedRepoUrl: 'https://github.com/dinilmusick/app-two',
    attachedRepoBranch: 'dev',
  });
  assert.equal(swapped.attachedRepoUrl, 'https://github.com/dinilmusick/app-two');
  assert.equal(swapped.attachedRepoBranch, 'dev');

  // Attach CI + Docker + Worker shards
  await service.addShard(furnace.id, {
    category: 'ci',
    provider: 'github_actions',
    providerAccountId: 'acc_gh',
    quotaUsed: 400,
    quotaTotal: 2000,
    quotaUnit: 'minutes',
  });
  await service.addShard(furnace.id, {
    category: 'container',
    provider: 'docker',
    providerAccountId: 'acc_docker',
    quotaUsed: 2,
    quotaTotal: 4,
    quotaUnit: 'containers',
  });
  await service.addShard(furnace.id, {
    category: 'worker',
    provider: 'atax_remote',
    remoteWorkerId: 'mac-mini-1',
  });

  const overview = await service.getOverview();
  assert.equal(overview.furnaces.length, 1);
  assert.equal(overview.summary.activeShards, 3);
  assert.equal(overview.summary.byCategory.ci, 1);
  assert.equal(overview.summary.byCategory.container, 1);
  assert.equal(overview.summary.byCategory.worker, 1);
  assert.equal(overview.summary.connectedAccounts, 3);
  // 20% + 50% averaged = 35%
  assert.equal(overview.summary.usagePercent, 35);
  assert.equal(calculateFurnaceUsage([]).usagePercent, null);
});

test('dispatchFernaRequest enforces same-origin on mutations and serves overview & CRUD', async () => {
  const service = new FernaService({ repo: new InMemoryFernaRepository(), listConsolidatedAccounts: async () => [] });
  const runtime = { service };

  const blocked = await dispatchFernaRequest(
    new Request('https://atax.local/api/ferna/furnaces', {
      method: 'POST',
      headers: { Origin: 'https://evil.example', 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'Blocked' }),
    }),
    runtime
  );
  assert.equal(blocked?.status, 403);

  const created = await dispatchFernaRequest(
    new Request('https://atax.local/api/ferna/furnaces', {
      method: 'POST',
      headers: { Origin: 'https://atax.local', 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'Python Furnace', stackProfile: 'python' }),
    }),
    runtime
  );
  assert.equal(created?.status, 201);

  const overview = await dispatchFernaRequest(new Request('https://atax.local/api/ferna/overview'), runtime);
  assert.equal(overview?.status, 200);
  assert.equal((overview?.body as any).furnaces.length, 1);

  const furnaceId = (created?.body as any).furnace.id;
  await service.updateFurnace(furnaceId, {
    attachedRepoUrl: 'https://github.com/dinilmusick/ferna-furnace-calculator',
    attachedRepoBranch: 'feat/calculator-app',
  });
  await service.addShard(furnaceId, {
    category: 'ci',
    provider: 'github_actions',
    label: 'Primary CI',
  });

  const activityRes = await dispatchFernaRequest(
    new Request(`https://atax.local/api/ferna/furnaces/${furnaceId}/activity`),
    runtime
  );
  assert.equal(activityRes?.status, 200);
  const actBody = activityRes?.body as any;
  assert.equal(actBody.loadedRepo.url, 'https://github.com/dinilmusick/ferna-furnace-calculator');
  assert.equal(actBody.loadedRepo.branch, 'feat/calculator-app');
  const actions = (actBody.events || []).map((e: any) => e.action);
  assert.ok(actions.includes('furnace.created'));
  assert.ok(actions.includes('repo.checkout'));
  assert.ok(actions.includes('shard.attached'));

  // Furnace CLI built-in + Skipo maintenance commands + shell injection guard
  const checkoutRes = await dispatchFernaRequest(
    new Request(`https://atax.local/api/ferna/furnaces/${furnaceId}/exec`, {
      method: 'POST',
      headers: { Origin: 'https://atax.local', 'Content-Type': 'application/json' },
      body: JSON.stringify({ command: 'repo checkout https://github.com/dinilmusick/calculator main' }),
    }),
    runtime
  );
  assert.equal(checkoutRes?.status, 200);
  assert.equal((checkoutRes?.body as any).ok, true);
  assert.equal((checkoutRes?.body as any).furnace.attachedRepoUrl, 'https://github.com/dinilmusick/calculator');

  const skipoRes = await dispatchFernaRequest(
    new Request(`https://atax.local/api/ferna/furnaces/${furnaceId}/exec`, {
      method: 'POST',
      headers: { Origin: 'https://atax.local', 'Content-Type': 'application/json' },
      body: JSON.stringify({ command: 'skipo check .' }),
    }),
    runtime
  );
  assert.equal(skipoRes?.status, 200);
  assert.equal((skipoRes?.body as any).ok, true);
  assert.match((skipoRes?.body as any).output, /skipo check \./);

  const blockedShell = await dispatchFernaRequest(
    new Request(`https://atax.local/api/ferna/furnaces/${furnaceId}/exec`, {
      method: 'POST',
      headers: { Origin: 'https://atax.local', 'Content-Type': 'application/json' },
      body: JSON.stringify({ command: 'skipo check . && rm -rf /' }),
    }),
    runtime
  );
  assert.equal(blockedShell?.status, 200);
  assert.equal((blockedShell?.body as any).ok, false);
  assert.equal((blockedShell?.body as any).exitCode, 1);
  assert.match((blockedShell?.body as any).output, /Blocked: shell control operators/);
});
