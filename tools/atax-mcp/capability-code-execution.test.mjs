import assert from 'node:assert/strict';
import test from 'node:test';

import {
  adaptLegacyAccountsToServiceAccounts,
  buildCanonicalEnvironmentCatalog,
  normalizeProviderManifestToServices,
} from './service-environment-adapter.mjs';
import {
  evaluateCodeEnvironmentCompatibility,
  routeCodeExecution,
  satisfiesVersionConstraint,
} from './code-execution-router.mjs';
import {
  composeCapabilityWorkflow,
  materializeRepositoryAsset,
  planRepositoryOperationExecution,
  storeRepositoryAsset,
} from './repository-assets.mjs';
import { getProviderManifest } from './provider-manifests.mjs';
import { createHandler } from './worker.mjs';

const NOW_MS = Date.parse('2026-11-30T10:00:00.000Z');
const FUTURE_RESET = '2026-12-01T00:00:00.000Z';

function makeAccount({
  provider,
  alias,
  accountId = `${provider}-${alias}`,
  ownerSubject = 'owner-a',
  capability = 'ci_cd',
  quotaTotal = 1000,
  quotaUsed = 100,
  confidence = 'fresh',
  observedAt = new Date(NOW_MS - 60_000).toISOString(),
  resetAt = FUTURE_RESET,
  enabled = true,
  constraints = {},
}) {
  const quotaRemaining = quotaTotal === null || quotaUsed === null ? null : Math.max(0, quotaTotal - quotaUsed);
  return {
    provider,
    alias,
    accountId,
    ownerSubject,
    enabled,
    policyConstraints: constraints,
    capabilities: { [capability]: { supported: true } },
    usageSnapshots: {
      [capability]: {
        capability,
        quota_total: quotaTotal,
        quota_used: quotaUsed,
        quota_remaining: quotaRemaining,
        unit: 'minutes',
        reset_at: resetAt,
        observed_at: observedAt,
        source: 'live_api',
        confidence,
        fresh: confidence === 'fresh',
        stale: confidence === 'stale',
        health_state: 'healthy',
        consecutive_errors: 0,
      },
    },
  };
}

test('ontology: provider manifests normalize to Services + TargetEnvironments without mutating legacy capabilities', () => {
  const ghManifest = getProviderManifest('github');
  const legacyCapsSnapshot = [...ghManifest.capabilities];
  const { services, environments } = normalizeProviderManifestToServices(ghManifest);

  assert.deepEqual(ghManifest.capabilities, legacyCapsSnapshot);
  assert.ok(services.some((s) => s.id === 'github:ci_cd' && s.type === 'api'));
  assert.ok(services.some((s) => s.id === 'github:fmrl_bridge' && s.type === 'api'));
  assert.ok(environments.some((e) => e.id === 'github:ubuntu_latest'));
  assert.ok(environments.some((e) => e.id === 'github:fmrl_disposable_bridge' && e.environmentKind === 'fmrl'));

  const catalog = buildCanonicalEnvironmentCatalog();
  assert.ok(catalog.services.some((s) => s.id === 'local_runtime:execution'));
  assert.ok(catalog.environments.some((e) => e.id === 'local_runtime:container'));

  const adapted = adaptLegacyAccountsToServiceAccounts([
    makeAccount({ provider: 'github', alias: 'PRIMARY', accountId: 'acc-123' }),
  ]);
  assert.equal(adapted[0].accountId, 'acc-123');
  assert.equal(adapted[0].alias, 'PRIMARY');
  assert.equal(adapted[0].serviceId, 'github:ci_cd');
  assert.ok(adapted[0]._legacyAccount);
});

test('environment compatibility: evaluates runtime, version, OS, arch, persistence, memory, and requirements', () => {
  assert.equal(satisfiesVersionConstraint('20.11.1', '>=20.0.0'), true);
  assert.equal(satisfiesVersionConstraint('18.20.4', '>=20.0.0'), false);

  const script = {
    id: 'script-py-ml',
    language: 'python',
    runtime: 'python',
    runtimeVersion: '>=3.11',
    environmentRequirements: {
      operatingSystem: 'linux',
      architecture: 'x64',
      persistenceRequired: true,
      memoryMb: 2048,
      timeoutSeconds: 600,
    },
    requirements: ['gpu'],
  };

  const incompatibleEdge = evaluateCodeEnvironmentCompatibility(script, {
    id: 'cloudflare:v8_isolate_workers',
    operatingSystem: 'edge',
    architecture: 'wasm',
    supportedRuntimes: ['javascript', 'typescript', 'v8_isolate'],
    persistenceSupported: false,
    timeoutSeconds: 30,
    requirements: [],
  });
  assert.equal(incompatibleEdge.eligible, false);
  assert.ok(incompatibleEdge.reasons.includes('language_incompatible:python'));
  assert.ok(incompatibleEdge.reasons.includes('persistence_unsupported'));
  assert.ok(incompatibleEdge.reasons.includes('missing_environment_requirement:gpu'));

  const compatibleLinux = evaluateCodeEnvironmentCompatibility(script, {
    id: 'custom:linux_gpu',
    operatingSystem: 'linux',
    architecture: 'x64',
    supportedRuntimes: ['python'],
    runtimeVersion: '3.12.2',
    persistenceSupported: true,
    memoryMb: 4096,
    timeoutSeconds: 1800,
    requirements: ['gpu'],
  });
  assert.equal(compatibleLinux.eligible, true);
  assert.deepEqual(compatibleLinux.reasons, []);
});

test('routing: target-environment compatibility is evaluated BEFORE account gravity with ordered fallback', () => {
  const script = {
    id: 'script-python-etl',
    language: 'python',
    runtime: 'python',
    environmentRequirements: {
      operatingSystem: 'linux',
      persistenceRequired: true,
    },
    targetEnvironments: ['cloudflare:v8_isolate_workers', 'github:ubuntu_latest'],
  };

  const accounts = [
    // Cloudflare has huge quota, but v8_isolate_workers is incompatible with Python + persistence
    makeAccount({
      provider: 'cloudflare',
      alias: 'CF_HUGE',
      capability: 'functions',
      quotaTotal: 100000,
      quotaUsed: 0,
    }),
    makeAccount({
      provider: 'github',
      alias: 'GH_MAIN',
      capability: 'ci_cd',
      quotaTotal: 2000,
      quotaUsed: 500,
    }),
  ];

  const decision = routeCodeExecution({
    capability: { id: 'cap-etl' },
    code: script,
    accounts,
    nowMs: NOW_MS,
  });

  assert.equal(decision.fallbackUsed, true);
  assert.equal(decision.fallbackChain[0].environmentId, 'cloudflare:v8_isolate_workers');
  assert.equal(decision.fallbackChain[0].compatible, false);
  assert.equal(decision.selected?.environmentId, 'github:ubuntu_latest');
  assert.equal(decision.selected?.account.providerId, 'github');
  assert.equal(decision.selected?.account.alias, 'GH_MAIN');
  assert.ok((decision.selected?.weight || 0) > 0);
});

test('routing: ordered fallback handles unavailable environments and unauthorized local runtime', () => {
  const script = {
    id: 'script-node-build',
    language: 'node',
    runtime: 'node',
    targetEnvironments: ['local_runtime:container', 'github:ubuntu_latest', 'gitlab:saas-linux-small-amd64'],
  };

  const accounts = [
    makeAccount({ provider: 'github', alias: 'GH_PRIMARY', capability: 'ci_cd', quotaTotal: 1000, quotaUsed: 100 }),
    makeAccount({ provider: 'gitlab', alias: 'GL_BACKUP', capability: 'ci_cd', quotaTotal: 1000, quotaUsed: 100 }),
  ];

  // Local runtime unauthorized + github marked unavailable -> falls back to gitlab
  const decision = routeCodeExecution({
    code: script,
    accounts,
    request: {
      localRuntimeAvailable: true,
      localRuntimeAuthorized: false,
      unavailableEnvironmentIds: ['github:ubuntu_latest'],
    },
    nowMs: NOW_MS,
  });

  assert.equal(decision.fallbackUsed, true);
  assert.equal(decision.selected?.environmentId, 'gitlab:saas-linux-small-amd64');
  assert.equal(decision.selected?.account.providerId, 'gitlab');

  const localRejected = decision.candidates.find((c) => c.environmentId === 'local_runtime:container');
  assert.equal(localRejected?.eligible, false);
  assert.equal(localRejected?.weight, 0);
});

test('account isolation & gravity: isolates owner accounts, prefers higher quota, rejects exhausted, degrades stale', () => {
  const script = {
    id: 'script-ci-test',
    language: 'node',
    runtime: 'node',
    targetEnvironments: ['github:ubuntu_latest'],
  };

  const accounts = [
    makeAccount({
      provider: 'github',
      alias: 'OTHER_OWNER',
      ownerSubject: 'owner-b',
      quotaTotal: 10000,
      quotaUsed: 0,
    }),
    makeAccount({
      provider: 'github',
      alias: 'EXHAUSTED',
      ownerSubject: 'owner-a',
      quotaTotal: 1000,
      quotaUsed: 1000,
    }),
    makeAccount({
      provider: 'github',
      alias: 'STALE_LOW',
      ownerSubject: 'owner-a',
      quotaTotal: 1000,
      quotaUsed: 200,
      confidence: 'stale',
      observedAt: new Date(NOW_MS - 86_400_000).toISOString(),
    }),
    makeAccount({
      provider: 'github',
      alias: 'FRESH_HIGH',
      ownerSubject: 'owner-a',
      quotaTotal: 2000,
      quotaUsed: 200,
      confidence: 'fresh',
    }),
  ];

  const decision = routeCodeExecution({
    code: script,
    accounts,
    request: { ownerSubject: 'owner-a' },
    nowMs: NOW_MS,
  });

  assert.equal(decision.candidates.some((c) => c.account.alias === 'OTHER_OWNER'), false);
  const exhausted = decision.candidates.find((c) => c.account.alias === 'EXHAUSTED');
  assert.equal(exhausted?.eligible, false);
  assert.equal(exhausted?.weight, 0);
  assert.equal(decision.selected?.account.alias, 'FRESH_HIGH');
});

test('repository assets: stores source as SHA-256 asset, fails closed on tamper, and routes callable operations', async () => {
  const repo = {
    id: 'repo-data-pipeline',
    originUrl: 'https://github.com/dinilmusick/example-pipeline',
    revision: 'abc123def456',
    language: 'python',
    runtime: 'python',
    targetEnvironments: ['github:ubuntu_latest'],
    operations: [
      {
        id: 'op-run-etl',
        slug: 'run-etl',
        name: 'Run ETL',
        entrypoint: 'scripts/run_etl.py',
        runtime: 'python',
        targetEnvironments: ['github:ubuntu_latest'],
        inputSchema: { required: ['dataset'] },
      },
    ],
  };

  const stored = await storeRepositoryAsset(repo, [
    { path: 'scripts/run_etl.py', content: 'print("ok")\n' },
  ]);
  assert.ok(stored.contentSha256);
  assert.ok(stored.assetRef.startsWith('asset://repo/repo-data-pipeline/'));

  const materialized = await materializeRepositoryAsset(repo, stored, 'github:ubuntu_latest');
  assert.equal(materialized.verifiedIntegrity, true);
  assert.equal(materialized.files.length, 1);
  assert.equal(materialized.originUrl, repo.originUrl);

  // Tampered payload must fail closed
  await assert.rejects(
    () =>
      materializeRepositoryAsset(
        repo,
        { ...stored, archivePayload: '{"tampered":true}' },
        'github:ubuntu_latest'
      ),
    /SHA-256 integrity verification/
  );

  // Missing required operation input must fail
  await assert.rejects(
    () =>
      planRepositoryOperationExecution({
        repository: repo,
        storedAsset: stored,
        operationSlug: 'run-etl',
        input: {},
        accounts: [makeAccount({ provider: 'github', alias: 'GH_MAIN' })],
        nowMs: NOW_MS,
      }),
    /Missing required operation input: dataset/
  );

  const plan = await planRepositoryOperationExecution({
    capability: { id: 'cap-pipeline' },
    repository: repo,
    storedAsset: stored,
    operationSlug: 'run-etl',
    input: { dataset: 'sales_2026' },
    accounts: [makeAccount({ provider: 'github', alias: 'GH_MAIN' })],
    nowMs: NOW_MS,
  });
  assert.equal(plan.decision.selected?.environmentId, 'github:ubuntu_latest');
  assert.equal(plan.materialized?.verifiedIntegrity, true);
});

test('workflow composition: composes Capabilities with upstream->downstream bindings and Code routing', () => {
  const capIngest = {
    id: 'cap-ingest',
    slug: 'ingest',
    code: [
      {
        id: 'script-fetch',
        language: 'node',
        runtime: 'node',
        targetEnvironments: ['github:ubuntu_latest'],
      },
    ],
  };
  const capAnalyze = {
    id: 'cap-analyze',
    slug: 'analyze',
    code: [
      {
        id: 'script-analyze',
        language: 'python',
        runtime: 'python',
        targetEnvironments: ['github:ubuntu_latest'],
      },
    ],
  };

  const result = composeCapabilityWorkflow({
    workflow: {
      id: 'wf-ingest-analyze',
      steps: [
        {
          id: 'step-1',
          capabilityId: 'cap-ingest',
          kind: 'script',
          codeId: 'script-fetch',
          outputPreview: { artifactUri: 'asset://batch/001' },
        },
        {
          id: 'step-2',
          capabilityId: 'cap-analyze',
          kind: 'script',
          codeId: 'script-analyze',
          inputBindings: [{ fromStepId: 'step-1', sourceOutput: 'artifactUri', targetInput: 'sourceUri' }],
        },
      ],
    },
    capabilitiesById: new Map([
      ['cap-ingest', capIngest],
      ['cap-analyze', capAnalyze],
    ]),
    accounts: [makeAccount({ provider: 'github', alias: 'GH_MAIN' })],
    nowMs: NOW_MS,
  });

  assert.equal(result.status, 'planned');
  assert.equal(result.steps.length, 2);
  assert.equal(result.steps[1].resolvedInputs.sourceUri, 'asset://batch/001');
  assert.equal(result.steps[1].routingDecision?.selected?.environmentId, 'github:ubuntu_latest');
});

test('mcp gateway: exposes Capability, Service, Code, Execution, and Workflow tools', async () => {
  const handler = createHandler();
  const req = new Request('http://localhost/mcp', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
  });
  const res = await handler(req, {
    MCP_SHARED_TOKEN_SHA256: 'unused-for-list',
  });
  assert.equal(res.status, 200);
  const body = await res.json();
  const toolNames = new Set((body.result?.tools || []).map((t) => t.name));

  for (const expected of [
    'atax_capability_service_register',
    'atax_capability_services_list',
    'atax_capability_script_register',
    'atax_capability_repository_register',
    'atax_code_execution_evaluate',
    'atax_code_execution_run',
    'atax_workflow_compose',
  ]) {
    assert.ok(toolNames.has(expected), `Expected MCP tool ${expected} to be registered`);
  }
});
