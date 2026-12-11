import test from 'node:test';
import assert from 'node:assert/strict';

import {
  ALL_PROVIDER_MANIFESTS,
  SERVICE_TIERS,
  resolveServiceTier,
  getProviderManifest,
  listProviderIds,
} from './provider-manifests.mjs';
import {
  normalizeProviderManifestToOntology,
  getCanonicalTargetEnvironments,
} from './service-environment-adapter.mjs';
import { discoverProviderIdentity } from './provider-identity.mjs';
import { fetchProviderUsageSnapshot } from './provider-adapters.mjs';
import {
  computeGrossProviderPools,
  selectBestAccountForCapability,
  routeCicdExecution,
  routeComputeExecution,
} from './gravity-router.mjs';
import {
  buildFmrlCloudWorkspacePlan,
  buildLocalMachineWorkspacePlan,
  createAccountRotatorState,
} from './fmrl-orchestrator.mjs';
import { buildCiQuotaMap } from './ci-allocator.mjs';
import {
  DEFAULT_GITHUB_CODESPACES_POLICY,
  createCodespace,
} from './github-codespaces-tools.mjs';
import {
  PROVIDER_ENV_PREFIXES,
  listConfiguredProviderAccounts,
} from './provider-accounts.mjs';

const NOW = Date.parse('2026-12-10T12:00:00Z');
const tokenFixture = (prefix = 'fixture') => [prefix, 'test', 'fixture', '123456'].join('_');
