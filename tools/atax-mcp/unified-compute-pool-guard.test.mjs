import test from 'node:test';
import assert from 'node:assert/strict';

import {
  GRAVITY_CLOUD_SANDBOX_PROVIDERS,
  GRAVITY_DOMAIN_PROFILES,
  GRAVITY_FORBIDDEN_COMPUTE_PROVIDERS,
  GRAVITY_GENERAL_CI_COMPUTE_PROVIDERS,
  GRAVITY_REPO_HOST_CI_PROVIDERS,
  evaluateGravityHardExclusions,
  isRepoHostCiProvider,
} from '../../shared/gravity-policy.mjs';

test('Codespaces are categorically excluded from every Gravity compute/hosting profile', () => {
  for (const provider of ['codespaces', 'github-codespaces', 'github_codespaces']) {
    const result = evaluateGravityHardExclusions({ domain: 'terra_burrow', provider, furnaceContext: false });
    assert.equal(result.allowed, false, provider);
    assert.equal(result.code, 'GRAVITY_HARD_EXCLUSION_CODESPACES');
  }
  assert.deepEqual([...GRAVITY_FORBIDDEN_COMPUTE_PROVIDERS], ['codespaces', 'github_codespaces']);
  assert.equal(GRAVITY_CLOUD_SANDBOX_PROVIDERS.includes('codespaces'), false);
  assert.equal(GRAVITY_DOMAIN_PROFILES.terra_burrow.excludedProviders.includes('codespaces'), true);
  assert.equal(GRAVITY_DOMAIN_PROFILES.terra_burrow.excludedProviders.includes('github_codespaces'), true);
});

test('non-repository CI is not mislabeled as repository-hosted CI', () => {
  for (const provider of ['circleci', 'semaphore', 'buildkite', 'buildkite_cloud', 'appveyor']) {
    assert.equal(isRepoHostCiProvider(provider), false, provider);
    assert.equal(GRAVITY_GENERAL_CI_COMPUTE_PROVIDERS.includes(provider), true, provider);
  }
  for (const provider of ['github_actions', 'gitlab_ci', 'bitbucket_pipelines', 'gitea_actions']) {
    assert.equal(isRepoHostCiProvider(provider), true, provider);
    assert.equal(GRAVITY_REPO_HOST_CI_PROVIDERS.includes(provider), true, provider);
  }
});

test('repository-hosted CI remains forbidden for general Techne compute', () => {
  for (const provider of ['github_actions', 'gitlab_ci', 'bitbucket_pipelines', 'gitea_actions']) {
    const result = evaluateGravityHardExclusions({
      domain: 'techne_workflow', provider, isGeneralTechneCompute: true, furnaceContext: false,
    });
    assert.equal(result.allowed, false, provider);
    assert.equal(result.code, 'GRAVITY_HARD_EXCLUSION_REPO_HOST_CI');
  }
});
