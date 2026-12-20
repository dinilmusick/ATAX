import test from 'node:test';
import assert from 'node:assert/strict';

import {
  GRAVITY_ENGINE_VERSION,
  GRAVITY_HARD_EXCLUSIONS,
  GRAVITY_RETENTION_PROTECTIONS,
  evaluateGravityHardExclusions,
  isFmrlProvider,
  isRepoHostCiProvider,
  resolveGravityRoutingProfile,
} from '../../shared/gravity-policy.mjs';
import {
  FERNA_FMRL_POLICY,
  FERNA_GRAVITY_ROUTING_POLICY,
  FERNA_PROVIDER_CATALOG,
  isSoftwareDevelopmentCapability,
} from '../../shared/elements/ferna/contract.mjs';
import {
  FERNA_WORKFLOW_NODE_EXTENSION,
  validateFernaWorkflowNode,
} from '../../shared/elements/ferna/workflow-node-adapter.mjs';
import {
  TECHNE_WORKFLOW_BURROW_SPEC,
  TERRA_BURROW_LIFECYCLE_POLICY,
  TERRA_GRAVITY_ROUTING_POLICY,
  buildTechneBurrowSeedInput,
  isPersistentProtectedBurrow,
} from '../../shared/elements/terra/contract.mjs';
import {
  TERRA_WORKFLOW_NODE_EXTENSION,
  validateTerraWorkflowNode,
} from '../../shared/elements/terra/workflow-node-adapter.mjs';
import { inferWorkflowModuleCategoryForTool } from '../../shared/stock-capabilities.mjs';
import { selectFernaCiTarget } from './buildkite-ci.mjs';
import { terraTools } from './elements/terra-tools.mjs';
import {
  MIN_POOL_RETENTION_HOURS,
  MIN_POOL_PR_RUNS_BEFORE_DELETE,
  isFmrlPoolEligibleForDeletion,
} from './fmrl-pool.mjs';
import {
  CODESPACE_MIN_DELETE_AGE_DAYS,
  CODESPACE_MIN_DELETE_AGE_HOURS,
  CODESPACE_MIN_DELETE_AGE_MINUTES,
  evaluateCodespaceDeleteEligibility,
} from './github-codespaces.mjs';

test('Gravity hard exclusions forbid repo-host CI for general Techne compute and retire FMRL as general router', () => {
  assert.equal(GRAVITY_ENGINE_VERSION, '3.0.0');
  assert.equal(GRAVITY_HARD_EXCLUSIONS.forbidRepoHostCiForGeneralTechneCompute, true);
  assert.equal(GRAVITY_HARD_EXCLUSIONS.forbidFmrlAsGeneralRouter, true);
  assert.equal(GRAVITY_HARD_EXCLUSIONS.requireExplicitUserApprovalForFmrlFallback, true);
  assert.equal(GRAVITY_HARD_EXCLUSIONS.preserveWeightedAccountDistribution, true);
  assert.equal(GRAVITY_HARD_EXCLUSIONS.preserveAccountIsolation, true);

  assert.equal(isRepoHostCiProvider('github_actions'), true);
  assert.equal(isRepoHostCiProvider('circleci'), true);
  assert.equal(isRepoHostCiProvider('cloudflare_workers'), false);
  assert.equal(isFmrlProvider('fmrl_disposable_public_bridge'), true);
  assert.equal(isFmrlProvider('buildkite'), false);

  const generalComputeCi = evaluateGravityHardExclusions({
    domain: 'ferna_furnace',
    provider: 'github_actions',
    isGeneralTechneCompute: true,
    furnaceContext: false,
  });
  assert.equal(generalComputeCi.allowed, false);
  assert.equal(generalComputeCi.code, 'GRAVITY_HARD_EXCLUSION_REPO_HOST_CI');

  const generalRouterFmrl = evaluateGravityHardExclusions({
    domain: 'terra_burrow',
    provider: 'fmrl_bridge',
    furnaceContext: false,
    userApprovedFmrlFallback: true,
    primaryProvidersExhausted: true,
  });
  assert.equal(generalRouterFmrl.allowed, false);
  assert.equal(generalRouterFmrl.code, 'FMRL_RETIRED_GENERAL_ROUTER');

  const unapprovedFmrl = evaluateGravityHardExclusions({
    domain: 'ferna_furnace',
    provider: 'fmrl_disposable_public_bridge',
    furnaceContext: true,
    userApprovedFmrlFallback: false,
    primaryProvidersExhausted: true,
    repository: 'dinilmusick/pocket-calc',
  });
  assert.equal(unapprovedFmrl.allowed, false);
  assert.equal(unapprovedFmrl.code, 'FMRL_EXPLICIT_USER_APPROVAL_REQUIRED');
  assert.equal(unapprovedFmrl.requiresExplicitUserApproval, true);

  const notExhaustedFmrl = evaluateGravityHardExclusions({
    domain: 'ferna_furnace',
    provider: 'fmrl_disposable_public_bridge',
    furnaceContext: true,
    userApprovedFmrlFallback: true,
    primaryProvidersExhausted: false,
    repository: 'dinilmusick/pocket-calc',
  });
  assert.equal(notExhaustedFmrl.allowed, false);
  assert.equal(notExhaustedFmrl.code, 'FMRL_NOT_LAST_RESORT');

  const approvedFmrl = evaluateGravityHardExclusions({
    domain: 'ferna_furnace',
    provider: 'fmrl_disposable_public_bridge',
    furnaceContext: true,
    userApprovedFmrlFallback: true,
    primaryProvidersExhausted: true,
    repository: 'dinilmusick/pocket-calc',
  });
  assert.equal(approvedFmrl.allowed, true);
  assert.equal(approvedFmrl.retentionPolicy.minRetentionHours, 168);
  assert.equal(approvedFmrl.retentionPolicy.minPrRunsBeforeDelete, 2000);

  const selectBlockedGeneral = selectFernaCiTarget({
    ciAccounts: [{ provider: 'github', alias: 'DINILMUSICK', enabled: true, lastProbeOk: true }],
    isGeneralTechneCompute: true,
    repository: 'dinilmusick/pocket-calc',
  });
  assert.equal(selectBlockedGeneral.tier, 'GRAVITY_EXCLUDED');
  assert.equal(selectBlockedGeneral.code, 'GRAVITY_HARD_EXCLUSION_REPO_HOST_CI');
});

test('Ferna consolidates software-development capabilities and enforces Gravity routing + FMRL fence', () => {
  assert.equal(FERNA_GRAVITY_ROUTING_POLICY.engine, 'gravity');
  assert.equal(FERNA_FMRL_POLICY.routingEngine, 'gravity');
  assert.equal(FERNA_FMRL_POLICY.fmrlRetiredAsGeneralRouter, true);
  assert.equal(FERNA_FMRL_POLICY.fmrlRequiresExplicitUserApproval, true);
  assert.equal(FERNA_PROVIDER_CATALOG.fmrl_bridge.requiresExplicitUserApproval, true);
  assert.equal(FERNA_WORKFLOW_NODE_EXTENSION.routingEngine, 'gravity');

  assert.equal(
    isSoftwareDevelopmentCapability({ slug: 'github-pr-tools', name: 'GitHub PR Helper', description: 'Manage branches and pull requests' }),
    true
  );
  assert.equal(
    isSoftwareDevelopmentCapability({ slug: 'custom-dev-script', name: 'Build Script', description: 'Run compiler', scripts: [{ id: 's1' }] }),
    true
  );
  assert.equal(
    isSoftwareDevelopmentCapability({ slug: 'terra-burrow-app', name: 'Burrow App', moduleCategory: 'terra' }),
    false
  );
  assert.equal(inferWorkflowModuleCategoryForTool({ name: 'atax_github_branch_create' }), 'ferna');
  assert.equal(inferWorkflowModuleCategoryForTool({ name: 'atax_ferna_furnace_exec' }), 'ferna');
  assert.equal(inferWorkflowModuleCategoryForTool({ name: 'atax_terra_burrow_upsert' }), 'terra');

  const unapprovedNode = validateFernaWorkflowNode({
    id: 'build_step',
    operation: 'build',
    furnaceId: 'furnace_1',
    useFmrlFallback: true,
    primaryProvidersExhausted: true,
    repository: 'dinilmusick/pocket-calc',
  });
  assert.equal(unapprovedNode.valid, false);
  assert.ok(unapprovedNode.errors.some((e) => /explicit user approval/i.test(e)));

  const approvedNode = validateFernaWorkflowNode({
    id: 'build_step',
    operation: 'build',
    furnaceId: 'furnace_1',
    useFmrlFallback: true,
    userApprovedFmrlFallback: true,
    primaryProvidersExhausted: true,
    repository: 'dinilmusick/pocket-calc',
  });
  assert.equal(approvedNode.valid, true);
  assert.equal(approvedNode.normalizedNode.routingEngine, 'gravity');
});

test('Terra consolidates Burrow lifecycle and protects the persistent Techne Burrow', async () => {
  assert.equal(TERRA_GRAVITY_ROUTING_POLICY.engine, 'gravity');
  assert.equal(TERRA_BURROW_LIFECYCLE_POLICY.canonicalWorkflowExecutor, 'techne');
  assert.equal(TECHNE_WORKFLOW_BURROW_SPEC.slug, 'techne-workflow-runtime');
  assert.equal(TECHNE_WORKFLOW_BURROW_SPEC.persistent, true);
  assert.equal(TECHNE_WORKFLOW_BURROW_SPEC.protectedFromDeletion, true);
  assert.equal(TERRA_WORKFLOW_NODE_EXTENSION.routingEngine, 'gravity');

  const seed = buildTechneBurrowSeedInput({ appUrl: 'https://atax.todadjp.workers.dev/' });
  assert.equal(seed.slug, 'techne-workflow-runtime');
  assert.equal(seed.appUrl, 'https://atax.todadjp.workers.dev');
  assert.equal(isPersistentProtectedBurrow(seed), true);
  assert.equal(isPersistentProtectedBurrow({ slug: 'cron-atlas', metadata: {} }), false);

  const pauseTechneNode = validateTerraWorkflowNode({
    id: 'pause_techne',
    operation: 'pause',
    burrowId: 'techne-workflow-runtime',
  });
  assert.equal(pauseTechneNode.valid, false);
  assert.ok(pauseTechneNode.errors.some((e) => /cannot pause the persistent Terra-managed Techne Burrow/i.test(e)));

  const healthTechneNode = validateTerraWorkflowNode({
    id: 'health_techne',
    operation: 'health_check',
    burrowId: 'techne-workflow-runtime',
  });
  assert.equal(healthTechneNode.valid, true);
  assert.equal(healthTechneNode.normalizedNode.routingEngine, 'gravity');

  const ensureTool = terraTools.find((t) => t.name === 'atax_terra_techne_burrow_ensure');
  assert.ok(ensureTool, 'Expected atax_terra_techne_burrow_ensure tool');
  const calls = [];
  const res = await ensureTool.invoke(
    { appUrl: 'https://atax.todadjp.workers.dev' },
    { isDb: true },
    { id: 'op' },
    {
      env: {
        __dispatchTerra: async (path, opts) => {
          calls.push({ path, opts });
          return { status: 201, body: { created: true, burrow: { id: 'burrow_techne', slug: 'techne-workflow-runtime' } } };
        },
      },
    }
  );
  assert.equal(res.ok, true);
  assert.equal(calls[0].path, '/api/terra/burrows/techne/ensure?ownerKey=default');
  assert.equal(calls[0].opts.method, 'POST');
});

test('Existing Codespace 72h and FMRL 7d + 2,000-PR-run retention protections remain intact', () => {
  assert.equal(CODESPACE_MIN_DELETE_AGE_DAYS, 3);
  assert.equal(CODESPACE_MIN_DELETE_AGE_HOURS, 72);
  assert.equal(CODESPACE_MIN_DELETE_AGE_MINUTES, 4320);
  assert.equal(GRAVITY_RETENTION_PROTECTIONS.codespaceMinDeleteAgeHours, 72);
  assert.equal(MIN_POOL_RETENTION_HOURS, 168);
  assert.equal(MIN_POOL_PR_RUNS_BEFORE_DELETE, 2000);

  const nowMs = Date.UTC(2026, 11, 20, 12, 0, 0);
  const youngCodespace = evaluateCodespaceDeleteEligibility(
    { name: 'atax-dev-1', created_at: new Date(nowMs - 24 * 3600_000).toISOString() },
    { nowMs }
  );
  assert.equal(youngCodespace.eligible, false);
  const matureCodespace = evaluateCodespaceDeleteEligibility(
    { name: 'atax-dev-1', created_at: new Date(nowMs - 80 * 3600_000).toISOString() },
    { nowMs }
  );
  assert.equal(matureCodespace.eligible, true);
  const youngPool = isFmrlPoolEligibleForDeletion(
    { created_at: new Date(nowMs - 48 * 3600_000).toISOString(), pr_runs_completed: 5000 },
    nowMs
  );
  assert.equal(youngPool.eligible, false);

  const lowRunPool = isFmrlPoolEligibleForDeletion(
    { created_at: new Date(nowMs - 240 * 3600_000).toISOString(), pr_runs_completed: 1500 },
    nowMs
  );
  assert.equal(lowRunPool.eligible, false);

  const eligiblePool = isFmrlPoolEligibleForDeletion(
    { created_at: new Date(nowMs - 240 * 3600_000).toISOString(), pr_runs_completed: 2000 },
    nowMs
  );
  assert.equal(eligiblePool.eligible, true);

  const profile = resolveGravityRoutingProfile('terra_burrow');
  assert.equal(profile.engine, 'gravity');
  assert.equal(profile.retentionProtections.codespaceMinDeleteAgeHours, 72);
});
