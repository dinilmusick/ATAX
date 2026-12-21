import test from 'node:test';
import assert from 'node:assert/strict';

import {
  renderArtifactTemplate,
  selectCapabilityArtifact,
  NON_REPO_CI_PROVIDERS,
} from './capability-artifact-dispatcher.mjs';
import { routeCicdExecution } from './gravity-router.mjs';
import { detectCodespacesEndpointTestingViolation } from './github-codespaces-tools.mjs';
import { FMRL_STATUS } from './fmrl-authorization.mjs';

test('renderArtifactTemplate substitutes variables cleanly and reports missing ones', () => {
  const result = renderArtifactTemplate(
    'drive={{DRIVE_ID}} repo={{TARGET_REPOSITORY}} max={{MAX_REPOS}} opt={{UNSET_VAR}}',
    { DRIVE_ID: 'hdrv_123', TARGET_REPOSITORY: 'dinilmusick/Relayforge', MAX_REPOS: 25 }
  );
  assert.equal(result.rendered, 'drive=hdrv_123 repo=dinilmusick/Relayforge max=25 opt=');
  assert.deepEqual(result.substituted, ['DRIVE_ID', 'TARGET_REPOSITORY', 'MAX_REPOS']);
  assert.deepEqual(result.missing, ['UNSET_VAR']);
});

test('selectCapabilityArtifact resolves built-in module-hydra and module-terra non-repo CI YAML artifacts', async () => {
  const hydraCircle = await selectCapabilityArtifact(null, {
    capability: 'module-hydra',
    preferredCiProviders: ['circleci', 'semaphore'],
  });
  assert.equal(hydraCircle.found, true);
  assert.equal(hydraCircle.artifact.slug, 'hydra-sync-mirror-circleci');
  assert.equal(hydraCircle.artifact.ci_provider, 'circleci');

  const terraSem = await selectCapabilityArtifact(null, {
    capability: 'module-terra',
    preferredCiProviders: ['semaphore', 'circleci'],
    forbidGitHubCi: true,
  });
  assert.equal(terraSem.found, true);
  assert.equal(terraSem.artifact.slug, 'terra-burrow-deploy-semaphore');
  assert.equal(terraSem.artifact.ci_provider, 'semaphore');
  assert.equal(terraSem.artifact.metadata.forbid_github_ci, true);
});

test('routeCicdExecution strictly forbids GitHub Actions CI for Terra Burrow deployments', () => {
  const accounts = [
    {
      provider: 'github',
      alias: 'DINILMUSICK',
      capabilities: { ci_cd: true },
      status: 'active',
      quota: { remaining_ratio: 0.9 },
    },
    {
      provider: 'circleci',
      alias: 'TODADJP',
      capabilities: { ci_cd: true },
      status: 'active',
      quota: { remaining_ratio: 0.85 },
    },
  ];

  const decision = routeCicdExecution(accounts, {
    repository: 'dinilmusick/my-app',
    sourceProvider: 'github',
    visibility: 'private',
    workloadType: 'burrow_deploy',
    burrowId: 'brw_123',
  });
  assert.equal(decision.tier, 'B_EXTERNAL_CI');
  assert.equal(decision.ci_execution_provider, 'circleci');

  const ghOnlyDecision = routeCicdExecution([accounts[0]], {
    repository: 'dinilmusick/my-app',
    sourceProvider: 'github',
    visibility: 'public',
    workloadType: 'burrow_deploy',
    forbidGitHubCi: true,
  });
  assert.notEqual(ghOnlyDecision.ci_execution_provider, 'github');
  assert.notEqual(ghOnlyDecision.tier, 'C_GITHUB_ACTIONS');
});

test('routeCicdExecution allows autonomous last-ditch FMRL without explicit user permission when all higher tiers are exhausted', () => {
  const accounts = [
    {
      provider: 'github',
      alias: 'DINILMUSICK',
      capabilities: { ci_cd: true },
      status: 'active',
      quota: { remaining_ratio: 0.9 },
      contract: { supports_fmrl_controller: true },
    },
  ];

  const decision = routeCicdExecution(accounts, {
    repository: 'dinilmusick/some-private-app',
    sourceProvider: 'github',
    visibility: 'private',
    allowDirectPrivateGithubActions: false,
    allowAutonomousFmrlLastResort: true,
  });

  assert.equal(decision.tier, 'D_FMRL_LAST_RESORT');
  assert.equal(decision.fmrl_status, FMRL_STATUS.FMRL_DISPATCH_PERMITTED);
  assert.equal(decision.fmrl_used, true);
  assert.equal(decision.requires_user_decision, false);
  assert.equal(decision.fmrl_authorization.autonomous_last_resort, true);
  assert.equal(decision.fmrl_workspace_account.alias, 'DINILMUSICK');
});

test('detectCodespacesEndpointTestingViolation blocks endpoint parity and HTTP endpoint testing on Codespaces', () => {
  const v1 = detectCodespacesEndpointTestingViolation({
    command: 'curl -s https://my-app.workers.dev/api/health',
  });
  assert.equal(v1?.blocked_by_codespaces_endpoint_policy, true);
  assert.equal(v1?.code, 'CODESPACES_ENDPOINT_TESTING_FORBIDDEN');
  assert.ok(v1?.recommended_providers.includes('daytona'));

  const v2 = detectCodespacesEndpointTestingViolation({
    command: 'node scripts/run-endpoint-parity.mjs',
  });
  assert.equal(v2?.blocked_by_codespaces_endpoint_policy, true);

  const ok = detectCodespacesEndpointTestingViolation({
    command: 'npm test',
  });
  assert.equal(ok, null);
});

test('NON_REPO_CI_PROVIDERS includes CircleCI and Semaphore', () => {
  assert.ok(NON_REPO_CI_PROVIDERS.includes('circleci'));
  assert.ok(NON_REPO_CI_PROVIDERS.includes('semaphore'));
});
