import test from 'node:test';
import assert from 'node:assert/strict';
import {
  KARMA_ADAPTER_FAMILIES,
  KARMA_CONTRACT_VERSION,
  KARMA_STATUSES,
  KARMA_WORKLOAD_KINDS,
  KarmaError,
  computeSha256Hex,
  createInMemoryKarmaStore,
  createKarmaEngine,
  evaluateKarmaPolicyBoundaries,
  redactKarmaSecrets,
  validateKarmaAdapter,
  validateKarmaExecutionRequest,
} from '../../shared/karma/index.mjs';
import { createAtaxKarmaService } from './karma-service.mjs';
import { KARMA_TOOL_NAMES, handleKarmaTool } from './karma-tools.mjs';

test('Karma contract: validates workloads, rejects plaintext secrets in env/secretRefs, and redacts secrets', () => {
  const secretEnvCheck = validateKarmaExecutionRequest({
    workload: { kind: 'code', source: { inline: 'console.log(1)' } },
    env: { GITHUB_TOKEN: 'ghp_1234567890abcdef1234567890' },
  });
  assert.equal(secretEnvCheck.valid, false);
  assert.ok(secretEnvCheck.errors.some((e) => e.includes('secretRefs')));

  const rawValueSecretRef = validateKarmaExecutionRequest({
    workload: { kind: 'code', source: { inline: 'console.log(1)' } },
    secretRefs: [{ envVar: 'API_KEY', provider: 'daytona', alias: 'PRIMARY', value: 'sk-raw-secret-1234567890' }],
  });
  assert.equal(rawValueSecretRef.valid, false);
  assert.ok(rawValueSecretRef.errors.some((e) => e.includes('never embed raw')));

  const redacted = redactKarmaSecrets({
    message: 'Failed with Bearer supersecrettoken123456 and ghp_abcdefghijklmnopqrstuvwxyz',
    apiKey: 'secret-value',
    safe: 'hello',
  });
  assert.equal(redacted.apiKey, '[REDACTED]');
  assert.equal(redacted.safe, 'hello');
  assert.ok(!redacted.message.includes('supersecrettoken123456'));
  assert.ok(!redacted.message.includes('ghp_abcdefghijklmnopqrstuvwxyz'));
});

test('Karma policy boundaries: excludes Codespaces, blocks FMRL/Supabase heavy compute, and restricts repo CI', () => {
  for (const excluded of ['codespaces', 'github_codespaces', 'github-codespaces']) {
    const res = evaluateKarmaPolicyBoundaries({ provider: excluded });
    assert.equal(res.allowed, false);
    assert.equal(res.code, 'KARMA_POLICY_CODESPACES_EXCLUDED');
  }

  const fmrl = evaluateKarmaPolicyBoundaries({ provider: 'fmrl' });
  assert.equal(fmrl.allowed, false);
  assert.equal(fmrl.code, 'KARMA_POLICY_FMRL_EXPLICIT_LAST_RESORT_ONLY');

  const supa = evaluateKarmaPolicyBoundaries({
    provider: 'supabase',
    request: { workload: { kind: 'build_test' }, policy: { timeoutSeconds: 120 } },
  });
  assert.equal(supa.allowed, false);
  assert.equal(supa.code, 'KARMA_POLICY_SUPABASE_NOT_GENERAL_COMPUTE');

  const repoCiGeneral = evaluateKarmaPolicyBoundaries({
    provider: 'github_actions',
    request: { workload: { kind: 'code', source: { inline: 'echo hi' } }, policy: {} },
  });
  assert.equal(repoCiGeneral.allowed, false);
  assert.equal(repoCiGeneral.code, 'KARMA_POLICY_REPO_CI_SCOPE_VIOLATION');

  const repoCiScoped = evaluateKarmaPolicyBoundaries({
    provider: 'github_actions',
    request: {
      workload: { kind: 'build_test', source: { repository: 'dinilmusick/ATAX', ref: 'main' } },
      policy: { repositoryLifecycleScoped: true },
    },
  });
  assert.equal(repoCiScoped.allowed, true);

  // Adapter registration must also reject Codespaces & FMRL and unimplemented ops
  const badCodespaces = validateKarmaAdapter({
    id: 'bad.cs',
    family: 'cloud_sandbox',
    providers: ['github_codespaces'],
    capabilities: { workloadKinds: ['code'], operations: ['submit', 'get'] },
    submit: async () => ({}),
    get: async () => ({}),
  });
  assert.equal(badCodespaces.valid, false);

  const badUnimplementedOp = validateKarmaAdapter({
    id: 'bad.op',
    family: 'cloud_sandbox',
    providers: ['daytona'],
    capabilities: { workloadKinds: ['code'], operations: ['submit', 'get', 'logs'] },
    submit: async () => ({}),
    get: async () => ({}),
  });
  assert.equal(badUnimplementedOp.valid, false);
});

test('Karma Engine: retryable failure re-enters Gravity with exclusion hints and records outcomes', async () => {
  const gravityCalls = [];
  const outcomes = [];
  let released = 0;

  const placementAuthority = {
    async place(_req, { attempt, excludedProviders }) {
      gravityCalls.push({ attempt, excludedProviders: [...excludedProviders] });
      if (!excludedProviders.includes('daytona')) {
        return { provider: 'daytona', opaqueAccountRef: 'acct_daytona_1', decisionId: 'grav_1' };
      }
      return { provider: 'e2b', opaqueAccountRef: 'acct_e2b_1', decisionId: 'grav_2' };
    },
  };

  const sandboxAdapter = {
    id: 'test.sandbox',
    family: KARMA_ADAPTER_FAMILIES.CLOUD_SANDBOX,
    providers: ['daytona', 'e2b'],
    capabilities: { workloadKinds: [KARMA_WORKLOAD_KINDS.CODE], operations: ['submit', 'get', 'release'] },
    async submit({ placement }) {
      if (placement.provider === 'daytona') {
        throw new KarmaError('PROVIDER_OVERLOADED', '503 capacity', { status: 503, retryable: true });
      }
      return { status: KARMA_STATUSES.SUCCEEDED, providerExecutionId: 'e2b_run_1', exitCode: 0, stdout: 'ok' };
    },
    async get() {
      return { status: KARMA_STATUSES.SUCCEEDED };
    },
    async release() {
      released += 1;
    },
  };

  const engine = createKarmaEngine({
    placementAuthority,
    store: createInMemoryKarmaStore(),
    adapters: [sandboxAdapter],
    recordOutcome: (o) => outcomes.push(o),
  });

  const receipt = await engine.execute({
    workload: { kind: 'code', source: { inline: 'print(42)' }, runtime: 'python' },
    policy: { maxRetries: 2, allowFallback: true },
  });

  assert.equal(receipt.status, KARMA_STATUSES.SUCCEEDED);
  assert.equal(receipt.placement.provider, 'e2b');
  assert.equal(receipt.attemptCount, 2);
  assert.equal(receipt.fencingToken, 2);
  assert.equal(gravityCalls.length, 2);
  assert.deepEqual(gravityCalls[1].excludedProviders, ['daytona']);
  assert.equal(outcomes.length, 2);
  assert.equal(outcomes[0].success, false);
  assert.equal(outcomes[1].success, true);
  assert.equal(released, 2);
});

test('Karma Engine: idempotency replay, owner isolation, and SHA-256 artifact verification', async () => {
  let submitCount = 0;
  const goodContent = 'artifact-payload-bytes';
  const goodSha = await computeSha256Hex(goodContent);

  const engine = createKarmaEngine({
    placementAuthority: { async place() { return { provider: 'e2b', opaqueAccountRef: 'acct_1' }; } },
    adapters: [{
      id: 'test.e2b',
      family: 'cloud_sandbox',
      providers: ['e2b'],
      capabilities: { workloadKinds: ['code'], operations: ['submit', 'get', 'collect'] },
      async submit() {
        submitCount += 1;
        return {
          status: KARMA_STATUSES.SUCCEEDED,
          providerExecutionId: `run_${submitCount}`,
          exitCode: 0,
          stdout: 'done',
          artifacts: [{ id: 'a1', name: 'out.txt', content: goodContent, sha256: goodSha, ownerId: 'owner_a' }],
        };
      },
      async get() { return { status: KARMA_STATUSES.SUCCEEDED }; },
      async collect(rec) { return { stdout: rec.stdoutPreview, artifacts: rec.artifacts }; },
    }],
  });

  const first = await engine.execute(
    { workload: { kind: 'code', source: { inline: '1+1' } }, policy: { idempotencyKey: 'idem-1' } },
    { ownerId: 'owner_a' }
  );
  const replay = await engine.execute(
    { workload: { kind: 'code', source: { inline: '1+1' } }, policy: { idempotencyKey: 'idem-1' } },
    { ownerId: 'owner_a' }
  );
  assert.equal(submitCount, 1);
  assert.equal(replay.executionId, first.executionId);
  assert.equal(replay.idempotentReplay, true);
  assert.equal(first.verification.allValid, true);
  assert.equal(first.artifacts[0].sha256, goodSha);

  await assert.rejects(
    () => engine.get(first.executionId, { ownerId: 'owner_b' }),
    (err) => err?.code === 'KARMA_FORBIDDEN'
  );

  // Tampered artifact checksum must fail verification
  const tamperEngine = createKarmaEngine({
    placementAuthority: { async place() { return { provider: 'e2b' }; } },
    adapters: [{
      id: 'test.tamper',
      family: 'cloud_sandbox',
      providers: ['e2b'],
      capabilities: { workloadKinds: ['code'], operations: ['submit', 'get'] },
      async submit() {
        return {
          status: KARMA_STATUSES.SUCCEEDED,
          artifacts: [{ id: 'bad', name: 'tampered.bin', content: 'tampered', sha256: '0'.repeat(64) }],
        };
      },
      async get() { return { status: KARMA_STATUSES.SUCCEEDED }; },
    }],
  });
  const tampered = await tamperEngine.execute({ workload: { kind: 'code', source: { inline: 'x' } } });
  assert.equal(tampered.status, KARMA_STATUSES.FAILED);
  assert.equal(tampered.error.code, 'KARMA_ARTIFACT_VERIFICATION_FAILED');
});

test('ATAX Karma Service: covers all 6 adapter families, honest unsupported ops, persistent identity, and module facades', async () => {
  const remoteJobs = new Map();
  const localWorkerStore = {
    async submitJob(job) {
      const id = `rw_${remoteJobs.size + 1}`;
      remoteJobs.set(id, { id, status: 'running', stdout: 'remote-step-1' });
      return { jobId: id, status: 'running' };
    },
    async getJob(id) {
      const j = remoteJobs.get(id);
      return j ? { ...j, status: 'succeeded', exitCode: 0, stdout: 'remote-complete' } : null;
    },
  };

  const service = createAtaxKarmaService({
    localWorkerStore,
    accountsBuilder: async () => [],
    outcomeRecorder: async () => {},
    credentialResolver: async (_env, _p, provider) => ({ token: `tok_${provider}_secret`, accountId: 'cf_acct_1' }),
    routeFn: async ({ preferredProviders, workloadKind }) => {
      const provider = preferredProviders?.[0] || (workloadKind === 'deployment' ? 'render' : 'atax_remote');
      return { selectedProvider: provider, selectedAccount: `acct_${provider}`, selectedResourceId: `res_${provider}`, decisionId: `dec_${provider}` };
    },
    sandboxExecutor: async (op) => {
      if (op === 'submit') return { status: 'running', providerExecutionId: 'sbx_1', stdout: 'booting' };
      if (op === 'logs') return { entries: [{ stream: 'stdout', message: 'Bearer leakedtoken1234567890 ok' }], hasMore: false };
      if (op === 'cancel') return { cancelled: true };
      return { status: 'succeeded' };
    },
    dispatchCi: async (route) => ({ status: 'queued', executionId: `ci_${route.provider}_1`, url: 'https://ci.example/1' }),
    inspectCi: async () => ({ status: 'succeeded', exitCode: 0, stdout: 'ci-pass' }),
    edgeExecutor: async () => ({
      status: 'succeeded',
      providerExecutionId: 'cf_dep_1',
      persistentResource: { provider: 'cloudflare_workers', resourceType: 'cloudflare_worker', scriptName: 'karma-edge', state: 'active' },
    }),
    hostingExecutor: async (op, { provider, record }) => {
      if (op === 'submit') {
        return {
          status: 'running',
          providerExecutionId: `${provider}_dep_1`,
          persistentResource: { provider, resourceType: `${provider}_service`, serviceId: 'srv_123', url: 'https://app.render.example', state: 'deploying' },
        };
      }
      if (op === 'get') {
        return { status: 'succeeded', persistentResource: { ...record.persistentResource, state: 'live' } };
      }
      return { cancelled: true, action: 'suspend' };
    },
  });

  // Verify all 6 adapter families are registered
  const caps = service.listCapabilities();
  assert.equal(caps.adapterCount, 6);
  const families = new Set(caps.adapters.map((a) => a.family));
  for (const fam of Object.values(KARMA_ADAPTER_FAMILIES)) {
    assert.ok(families.has(fam), `Missing adapter family: ${fam}`);
  }

  // 1. ATAX Remote via Techne facade
  const techne = service.forTechne();
  const r1 = await techne.execute({ workload: { kind: 'command', command: 'uname -a' }, requirements: { target: { provider: 'atax_remote' } } });
  assert.equal(r1.placement.adapterFamily, 'atax_remote');
  assert.equal(r1.placement.gravity.domain, 'techne_workflow');
  const c1 = await techne.collect(r1.executionId);
  assert.equal(c1.status, 'succeeded');
  assert.equal(c1.stdout, 'remote-complete');

  // 2. Cloud Sandbox via Ferna facade (live logs redacted + remote cancel)
  const ferna = service.forFerna();
  const r2 = await ferna.execute({ workload: { kind: 'code', source: { inline: 'print(1)' } }, requirements: { target: { provider: 'daytona' } } });
  assert.equal(r2.placement.adapterFamily, 'cloud_sandbox');
  assert.equal(r2.placement.gravity.domain, 'ferna_furnace');
  const l2 = await ferna.logs(r2.executionId);
  assert.equal(l2.supported, true);
  assert.ok(!l2.entries[0].message.includes('leakedtoken1234567890'));
  const cancel2 = await ferna.cancel(r2.executionId, 'stop sandbox');
  assert.equal(cancel2.providerCancelSupported, true);
  assert.equal(cancel2.cancellationMode, 'provider_and_local');

  // 3. Non-Repo CI (honest unsupported logs & local-only cancel)
  const r3 = await service.execute({ workload: { kind: 'build_test', command: 'npm test' }, requirements: { target: { provider: 'circleci' } } });
  assert.equal(r3.placement.adapterFamily, 'non_repo_ci');
  const l3 = await service.logs(r3.executionId);
  assert.equal(l3.supported, false);
  const cancel3 = await service.cancel(r3.executionId, 'abort ci');
  assert.equal(cancel3.providerCancelSupported, false);
  assert.equal(cancel3.cancellationMode, 'local_only');

  // 4. Repo CI (allowed only when repositoryLifecycleScoped: true)
  const r4 = await service.execute({
    workload: { kind: 'build_test', source: { repository: 'dinilmusick/ATAX', ref: 'main' } },
    requirements: { target: { provider: 'github_actions' } },
    policy: { repositoryLifecycleScoped: true },
  });
  assert.equal(r4.placement.adapterFamily, 'repo_ci');
  const g4 = await service.get(r4.executionId);
  assert.equal(g4.status, 'succeeded');

  // 5. Edge Serverless (Cloudflare Workers)
  const r5 = await service.execute({
    workload: { kind: 'deployment', source: { inline: 'export default {}' }, deployment: { name: 'karma-edge' } },
    requirements: { target: { provider: 'cloudflare_workers' } },
  });
  assert.equal(r5.placement.adapterFamily, 'edge_serverless');
  assert.equal(r5.persistentResource.scriptName, 'karma-edge');

  // 6. Persistent Hosting via Terra facade (preserves persistent service identity)
  const terra = service.forTerra();
  const r6 = await terra.execute({
    workload: { kind: 'deployment', source: { repository: 'dinilmusick/ATAX' }, deployment: { name: 'web-app' } },
    requirements: { target: { provider: 'render' } },
  });
  assert.equal(r6.placement.adapterFamily, 'persistent_hosting');
  assert.equal(r6.placement.gravity.domain, 'terra_burrow');
  assert.equal(r6.persistentResource.serviceId, 'srv_123');
  const g6 = await terra.get(r6.executionId);
  assert.equal(g6.status, 'succeeded');
  assert.equal(g6.persistentResource.state, 'live');
});

test('Karma MCP tools: atax_karma_* tools execute full lifecycle cleanly', async () => {
  assert.deepEqual([...KARMA_TOOL_NAMES], [
    'atax_karma_execute',
    'atax_karma_get',
    'atax_karma_logs',
    'atax_karma_cancel',
    'atax_karma_collect',
    'atax_karma_capabilities',
  ]);

  const service = createAtaxKarmaService({
    accountsBuilder: async () => [],
    outcomeRecorder: async () => {},
    routeFn: async () => ({ selectedProvider: 'e2b', selectedAccount: 'acct_e2b' }),
    sandboxExecutor: async (op) => {
      if (op === 'submit') return { status: 'succeeded', providerExecutionId: 'sbx_tool_1', exitCode: 0, stdout: 'tool-ok' };
      return { status: 'succeeded', stdout: 'tool-ok' };
    },
  });

  const caps = await handleKarmaTool('atax_karma_capabilities', {}, { service });
  assert.equal(caps.ok, true);
  assert.equal(caps.contractVersion, KARMA_CONTRACT_VERSION);
  assert.equal(caps.adapterCount, 6);

  const exec = await handleKarmaTool('atax_karma_execute', {
    workload: { kind: 'code', source: { inline: 'console.log("hi")' }, runtime: 'node' },
  }, { service, principal: { userId: 'user_1' } });
  assert.equal(exec.ok, true);
  assert.equal(exec.receipt.status, 'succeeded');

  const collected = await handleKarmaTool('atax_karma_collect', { executionId: exec.receipt.executionId }, { service, principal: { userId: 'user_1' } });
  assert.equal(collected.ok, true);
  assert.equal(collected.stdout, 'tool-ok');

  const forbidden = await handleKarmaTool('atax_karma_get', { executionId: exec.receipt.executionId }, { service, principal: { userId: 'other_user' } });
  assert.equal(forbidden.ok, false);
  assert.equal(forbidden.error.code, 'KARMA_FORBIDDEN');
});
