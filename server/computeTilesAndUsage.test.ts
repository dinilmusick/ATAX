import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { ATAX_MODULES } from '../shared/atax-module-registry.mjs';
import {
  computeCloudAccountUsage,
  computeLocalWorkerUsage,
  computeRemoteMachineUsage,
} from '../src/components/elements/ferna/usage.ts';

test('ATAX_MODULES uses canonical Hydra, Ferna, Terra, and Active ATAX Deployments terminology with Work Sockets removed from UI', () => {
  const worksockets = ATAX_MODULES.find((m) => String(m.id) === 'worksockets');
  assert.equal(worksockets, undefined, 'Work Sockets must be removed from primary UI modules');

  const hydra = ATAX_MODULES.find((m) => m.id === 'hydra');
  assert.ok(hydra);
  assert.equal(hydra.label, 'Hydra');
  assert.equal(hydra.frontendStatePath, '/api/hydra/overview');

  const ferna = ATAX_MODULES.find((m) => m.id === 'ferna');
  assert.ok(ferna);
  assert.equal(ferna.label, 'Ferna');
  assert.equal(ferna.frontendStatePath, '/api/ferna/overview');

  const terra = ATAX_MODULES.find((m) => m.id === 'terra');
  assert.ok(terra);
  assert.equal(terra.label, 'Terra');
  assert.equal(terra.frontendStatePath, '/api/terra/overview');

  const deployments = ATAX_MODULES.find((m) => m.id === 'deployments');
  assert.ok(deployments);
  assert.equal(deployments.label, 'Active ATAX Deployments');
  assert.equal(deployments.toolName, 'atax_module_workers');
  assert.equal(deployments.frontendStatePath, '/api/atax-deployments');
});

test('ATAX Remote machine usage derives only from real online/busy state', () => {
  assert.deepEqual(
    computeRemoteMachineUsage({
      worker_id: 'Monking-MacMini-1-darwin-x64',
      status: 'idle',
      online: true,
      current_job_id: null,
    }),
    { percent: 0, state: 'measured' }
  );

  assert.deepEqual(
    computeLocalWorkerUsage({
      worker_id: 'Monking-MacMini-1-darwin-x64',
      status: 'busy',
      online: true,
      current_job_id: 'ljob_123',
    }),
    { percent: 100, state: 'measured' }
  );

  assert.deepEqual(
    computeLocalWorkerUsage({
      worker_id: 'offline-box',
      status: 'offline',
      online: false,
    }),
    { percent: null, state: 'offline' }
  );
});

test('computeCloudAccountUsage computes real percentages and never invents values when totals are unavailable', () => {
  assert.deepEqual(
    computeCloudAccountUsage({
      provider: 'github',
      providerLabel: 'GitHub',
      accountId: 'gh-1',
      alias: 'DINILMUSICK',
      enabled: true,
      capabilities: ['ci_cd'],
      usageSnapshots: {
        ci_cd: { quota_used: 250, quota_total: 2000, quota_remaining: 1750, unit: 'minutes' },
      },
    }),
    { percent: 13, state: 'measured' }
  );

  assert.deepEqual(
    computeCloudAccountUsage({
      provider: 'render',
      providerLabel: 'Render',
      accountId: 'render-1',
      alias: 'TODADJP',
      enabled: true,
      capabilities: ['compute'],
      usageSnapshots: {
        compute: { quota_used: null, quota_total: null, quota_remaining: null, unit: 'hours' },
      },
    }),
    { percent: null, state: 'unavailable' }
  );
});

test('IntelligenceRouterView and FernaView omit forbidden metadata labels', () => {
  const intelSrc = readFileSync(resolve('src/components/IntelligenceRouterView.tsx'), 'utf8');
  assert.ok(!intelSrc.includes('Not scored yet'), 'Intelligence tile must not render "Not scored yet"');
  assert.ok(!intelSrc.includes('Live provider</span>'), 'Intelligence tile must not render "Live provider" badge');
  assert.ok(intelSrc.includes('Gauge'), 'IntelligenceRouterView must import/use Gauge fallback icon');

  const fernaSrc = readFileSync(resolve('src/components/elements/ferna/FernaView.tsx'), 'utf8');
  assert.ok(!fernaSrc.includes('identity not probed'), 'Ferna tile must not render identity metadata');
  assert.ok(!fernaSrc.includes('No cached usage snapshot yet'), 'Ferna tile must not render explanatory copy');
  assert.ok(fernaSrc.includes('/api/ferna/overview'), 'FernaView must query canonical /api/ferna/overview endpoint');
});
