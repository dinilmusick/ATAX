import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  createEmptyCapabilityRecord,
  mergeCapabilitiesCatalog,
  slugifyCapabilityText,
} from './capabilityOverlay.ts';

describe('capabilityOverlay utilities', () => {
  it('slugifies titles cleanly', () => {
    assert.equal(slugifyCapabilityText('Cloudflare Workers & D1!'), 'cloudflare-workers-d1');
    assert.equal(slugifyCapabilityText('  Deploy   Service  '), 'deploy-service');
  });

  it('merges custom capabilities, component overrides, and deletions', () => {
    const baseA = createEmptyCapabilityRecord({
      id: 'skill-cap:1',
      name: 'Alpha Skill',
      slug: 'alpha-skill',
    });
    const baseB = createEmptyCapabilityRecord({
      id: 'skill-cap:2',
      name: 'Beta Skill',
      slug: 'beta-skill',
    });
    const customC = createEmptyCapabilityRecord({
      id: 'custom-cap-deploy',
      name: 'Deploy Pipeline',
      slug: 'deploy-pipeline',
      description: 'Runs deploy script',
    });

    const merged = mergeCapabilitiesCatalog([baseA, baseB], {
      customCapabilities: [customC],
      deletedCapabilityIds: ['skill-cap:2'],
      capabilityOverrides: {
        'skill-cap:1': {
          name: 'Alpha Skill Updated',
          scripts: [
            {
              id: 'sc-1',
              name: 'run.sh',
              path: 'scripts/run.sh',
              assetType: 'script',
              executable: true,
              inputs: ['env'],
              outputs: ['url'],
            },
          ],
        },
      },
    });

    assert.equal(merged.length, 2);
    assert.deepEqual(
      merged.map((c) => c.id),
      ['skill-cap:1', 'custom-cap-deploy']
    );
    assert.equal(merged[0].name, 'Alpha Skill Updated');
    assert.equal(merged[0].scripts.length, 1);
    assert.equal(merged[1].slug, 'deploy-pipeline');
  });
});
