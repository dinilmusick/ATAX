import { ATAX_MODULES } from '../../shared/atax-module-registry.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import {
  CANONICAL_CAPABILITIES,
  CAPABILITY_LABELS,
  getProviderManifest,
  resolveAccountCapabilities,
} from './provider-manifests.mjs';
import { normalizeProviderManifestToServices } from './service-environment-adapter.mjs';
import {
  CODESPACES_FREE_TIER_QUOTA,
  createCodespace,
  listCodespaces,
  listCodespaceMachines,
  inspectCodespace,
  startCodespace,
  stopCodespace,
  deleteCodespace,
  publishCodespace,
  verifyCodespaceDeleted,
  waitForCodespaceReady,
} from './github-codespaces.mjs';
import {
  assertSafeBridgeUrl,
  buildSshConnectionSpec,
  createCodespaceExecutionBridge,
  scrubTransportOutput,
  validateWorkspaceRelativePath,
} from './github-codespaces-transport.mjs';
import {
  CODESPACE_LIFECYCLE_STAGES,
  runCodespaceWorkspaceLifecycle,
  reconcileOrphanCodespaces,
} from './github-codespaces-lifecycle.mjs';
import {
  FMRL_PLANES,
  GITHUB_EXECUTION_PLANES,
  buildCodespacesWorkspacePlan,
  buildFmrlCloudWorkspacePlan,
} from './fmrl-orchestrator.mjs';
import { createHandler } from './worker.mjs';
import { ensureTestWorkingBrainSession, createSessionBindingRpcHandler } from './test-session-bootstrap.mjs';

const noopSleep = async () => {};

// ---------------------------------------------------------------------------
// Area A: Provider Manifest, Service/Environment Separation, and 7 REST Endpoints
// ---------------------------------------------------------------------------
test('Area A: GitHub provider manifest declares codespaces capability, free-tier quota metadata, and separate service/environment', () => {
  assert.ok(CANONICAL_CAPABILITIES.includes('codespaces'));
  assert.equal(CAPABILITY_LABELS.codespaces, 'GitHub Codespaces');

  const gh = getProviderManifest('github');
  assert.ok(gh.capabilities.includes('codespaces'));
  assert.equal(gh.capability_contracts.codespaces.supported, true);
  assert.equal(gh.capability_contracts.codespaces.execution_plane, 'github_codespaces');
  assert.equal(gh.capability_contracts.codespaces.free_monthly_core_hours, 120);
  assert.equal(gh.capability_contracts.codespaces.free_storage_gb_month, 15);
  assert.equal(gh.capability_contracts.codespaces.default_idle_timeout_minutes, 30);
  assert.equal(gh.capability_contracts.codespaces.separate_from_github_actions, true);
  assert.equal(gh.capability_contracts.codespaces.endpoints.length, 7);

  const resolved = resolveAccountCapabilities('github', { metadata: { plan_tier: 'free' } });
  assert.equal(resolved.codespaces.default_monthly_core_hours, 120);
  assert.equal(resolved.codespaces.default_storage_gb_month, 15);
  assert.equal(resolved.codespaces.quota_unit, 'core_hours');

  const normalized = normalizeProviderManifestToServices(gh);
  const csService = normalized.services.find((s) => s.id === 'github:codespaces');
  const fmrlService = normalized.services.find((s) => s.id === 'github:fmrl_bridge');
  const ciService = normalized.services.find((s) => s.id === 'github:ci_cd');
  assert.ok(csService && fmrlService && ciService);
  assert.deepEqual(csService.environmentIds, ['github:codespaces_linux']);
  assert.equal(csService.quotaUnit, 'core_hours');
  assert.equal(csService.metadata.executionPlane, 'github_codespaces');
  assert.notDeepEqual(csService.environmentIds, fmrlService.environmentIds);

  const csEnv = normalized.environments.find((e) => e.id === 'github:codespaces_linux');
  assert.ok(csEnv);
  assert.equal(csEnv.environmentKind, 'codespaces');
  assert.equal(csEnv.persistenceSupported, true);
  assert.equal(csEnv.timeoutSeconds, 1800);
});

test('Area A: all 7 GitHub Codespaces REST lifecycle endpoints, machine listing, and 403 permission diagnostics', async () => {
  const calls = [];
  let deleted = false;
  let createdAtValue = new Date(Date.now() - 2 * 3_600_000).toISOString();
  const sampleCs = (state = 'Available') => ({
    name: 'atax-dev-123',
    display_name: 'atax-task-1',
    state,
    created_at: createdAtValue,
    repository: { full_name: 'dinilmusick/ATAX', private: false },
    git_status: { ref: 'main', sha: 'a'.repeat(40), has_uncommitted_changes: false, has_unpushed_changes: false },
    machine: { name: 'basicLinux32gb', display_name: '2 cores, 8 GB RAM, 32 GB storage', cpus: 2, memory_in_bytes: 8589934592, storage_in_bytes: 34359738368 },
    location: 'SouthEastAsia',
    idle_timeout_minutes: 30,
    web_url: 'https://atax-dev-123.github.dev',
  });

  const fakeFetch = async (url, init = {}) => {
    const method = init.method || 'GET';
    calls.push({ method, url: String(url) });
    if (method === 'GET' && String(url).includes('/repos/dinilmusick/ATAX/codespaces/machines')) {
      return Response.json({ total_count: 1, machines: [{ name: 'basicLinux32gb', display_name: '2 cores', cpus: 2 }] });
    }
    if (method === 'POST' && url === 'https://api.github.com/repos/dinilmusick/ATAX/codespaces') {
      return Response.json(sampleCs('Queued'), { status: 201 });
    }
    if (method === 'GET' && String(url).startsWith('https://api.github.com/user/codespaces?')) {
      return Response.json({ total_count: 1, codespaces: [sampleCs('Available')] });
    }
    if (method === 'GET' && url === 'https://api.github.com/user/codespaces/atax-dev-123') {
      if (deleted) return Response.json({ message: 'Not Found' }, { status: 404 });
      return Response.json(sampleCs('Available'));
    }
    if (method === 'POST' && url === 'https://api.github.com/user/codespaces/atax-dev-123/start') {
      return Response.json(sampleCs('Available'));
    }
    if (method === 'POST' && url === 'https://api.github.com/user/codespaces/atax-dev-123/stop') {
      return Response.json(sampleCs('Shutdown'));
    }
    if (method === 'POST' && url === 'https://api.github.com/user/codespaces/atax-dev-123/publish') {
      return Response.json(sampleCs('Available'), { status: 201 });
    }
    if (method === 'DELETE' && url === 'https://api.github.com/user/codespaces/atax-dev-123') {
      deleted = true;
      return new Response(null, { status: 202 });
    }
    return Response.json({ message: 'Resource not accessible by personal access token' }, { status: 403 });
  };

  const machines = await listCodespaceMachines({ fetcher: fakeFetch, token: 'ghp_testtoken123456789012', repository: 'dinilmusick/ATAX' });
  assert.equal(machines.machines.length, 1);
  assert.equal(machines.machines[0].core_hours_per_active_hour, 2);

  const created = await createCodespace({ fetcher: fakeFetch, token: 'ghp_testtoken123456789012', repository: 'dinilmusick/ATAX', ref: 'main' });
  assert.equal(created.codespace.name, 'atax-dev-123');
  assert.equal(created.codespace.machine.approx_free_tier_hours, 60);
  assert.equal(created.quota_policy.compute_core_hours_monthly, 120);

  const listed = await listCodespaces({ fetcher: fakeFetch, token: 'ghp_testtoken123456789012', repository: 'dinilmusick/ATAX' });
  assert.equal(listed.codespaces.length, 1);

  const inspected = await inspectCodespace({ fetcher: fakeFetch, token: 'ghp_testtoken123456789012', name: 'atax-dev-123' });
  assert.equal(inspected.found, true);
  assert.equal(inspected.codespace.state, 'Available');

  const started = await startCodespace({ fetcher: fakeFetch, token: 'ghp_testtoken123456789012', name: 'atax-dev-123' });
  assert.equal(started.codespace.state, 'Available');

  const stopped = await stopCodespace({ fetcher: fakeFetch, token: 'ghp_testtoken123456789012', name: 'atax-dev-123' });
  assert.equal(stopped.codespace.state, 'Shutdown');
  assert.ok(stopped.storage_quota_warning.includes('15 GB-month'));

  const published = await publishCodespace({ fetcher: fakeFetch, token: 'ghp_testtoken123456789012', name: 'atax-dev-123', repository_name: 'new-app' });
  assert.equal(published.codespace.name, 'atax-dev-123');

  // Newly created Codespace (< 3 days) must be blocked from immediate deletion
  const blockedDel = await deleteCodespace({ fetcher: fakeFetch, token: 'ghp_testtoken123456789012', name: 'atax-dev-123', sleepFn: noopSleep });
  assert.equal(blockedDel.deleted, false);
  assert.equal(blockedDel.blocked_by_min_age_policy, true);
  assert.equal(blockedDel.min_delete_age_days, 3);
  assert.equal(deleted, false);

  // Once >= 3 days (72h) old, deletion proceeds and verifies HTTP 404
  createdAtValue = new Date(Date.now() - 75 * 3_600_000).toISOString();
  const delRes = await deleteCodespace({ fetcher: fakeFetch, token: 'ghp_testtoken123456789012', name: 'atax-dev-123', sleepFn: noopSleep });
  assert.equal(delRes.deleted, true);
  assert.equal(delRes.cleanup_verified, true);
  assert.equal(delRes.verification.http_status, 404);

  // 403 permission error surfaces actionable Codespaces scope guidance without leaking token
  await assert.rejects(
    () => inspectCodespace({ fetcher: fakeFetch, token: 'ghp_supersecrettoken123456', name: 'forbidden-cs' }),
    (err) => err.message.includes('HTTP 403') && err.message.includes('Codespaces: write') && !err.message.includes('ghp_supersecrettoken123456'),
  );
});

// ---------------------------------------------------------------------------
// Area B: Secure Remote Development Execution Transport
// ---------------------------------------------------------------------------
test('Area B: remote execution bridge executes commands/files/processes/ports, scrubs secrets, rejects path traversal, and provides gh ssh fallback', async () => {
  assert.throws(() => validateWorkspaceRelativePath('../etc/passwd'), /parent traversal/);
  assert.throws(() => validateWorkspaceRelativePath('/etc/passwd'), /relative/);
  assert.throws(() => assertSafeBridgeUrl('http://bridge.example.com'), /HTTPS/);
  assert.throws(() => assertSafeBridgeUrl('https://127.0.0.1:8080'), /public HTTPS host/);

  // Unconfigured bridge returns sanitized gh codespace ssh handoff spec
  const cliBridge = createCodespaceExecutionBridge({ accountAlias: 'DINILMUSICK' });
  assert.equal(cliBridge.mode, 'ssh_cli_spec');
  const specRes = await cliBridge.execCommand({ codespaceName: 'atax-dev-123', command: 'npm test', cwd: 'tools/atax-mcp' });
  assert.equal(specRes.executed, false);
  assert.equal(specRes.transport, 'ssh_cli_spec');
  assert.ok(specRes.ssh_spec.ssh_command.includes('gh codespace ssh -c atax-dev-123'));

  // Configured HTTPS bridge executes commands, reads/writes files, manages processes, inspects ports, and scrubs secrets
  const syntheticGhFixture = ['ghp', '1234567890abcdefghijklmno'].join('_');
  const syntheticBridgeFixture = ['bridge', 'fixture', '999999'].join('-');
  const fakeBridgeFetch = async (url, init = {}) => {
    const body = JSON.parse(init.body);
    if (String(url).endsWith('/v1/codespaces/exec')) {
      return Response.json({
        exit_code: 0,
        stdout: `Tests passed; leaked ${syntheticGhFixture} and ${body.codespace_name}`,
        stderr: '',
        duration_ms: 420,
      });
    }
    if (String(url).endsWith('/v1/codespaces/files/read')) {
      return Response.json({ content: 'export const ok = true;\n' });
    }
    if (String(url).endsWith('/v1/codespaces/files/write')) {
      return Response.json({ bytes_written: body.content.length });
    }
    if (String(url).endsWith('/v1/codespaces/process')) {
      return Response.json({ status: 'running', pid: 4321, port: 3000 });
    }
    if (String(url).endsWith('/v1/codespaces/ports')) {
      return Response.json({ ports: [{ sourcePort: 3000, label: 'web', browseUrl: 'https://atax-dev-123-3000.app.github.dev', visibility: 'private' }] });
    }
    return new Response('Not found', { status: 404 });
  };

  const relayBridge = createCodespaceExecutionBridge({
    bridgeUrl: 'https://codespaces-bridge.example.com',
    bridgeToken: syntheticBridgeFixture,
    githubToken: syntheticGhFixture,
    accountAlias: 'DINILMUSICK',
    fetcher: fakeBridgeFetch,
  });
  assert.equal(relayBridge.mode, 'http_relay');

  const execRes = await relayBridge.execCommand({ codespaceName: 'atax-dev-123', command: 'npm test' });
  assert.equal(execRes.ok, true);
  assert.equal(execRes.exit_code, 0);
  assert.equal(execRes.stdout.includes(syntheticGhFixture), false);
  assert.ok(execRes.stdout.includes('[REDACTED]'));

  const readRes = await relayBridge.readFile({ codespaceName: 'atax-dev-123', path: 'src/index.ts' });
  assert.equal(readRes.content, 'export const ok = true;\n');

  const writeRes = await relayBridge.writeFile({ codespaceName: 'atax-dev-123', path: 'src/index.ts', content: 'export const ok = 2;\n' });
  assert.equal(writeRes.bytes_written, 21);

  const procRes = await relayBridge.manageProcess({ codespaceName: 'atax-dev-123', action: 'start', name: 'dev-server', command: 'npm run dev', port: 3000 });
  assert.equal(procRes.pid, 4321);
  assert.equal(procRes.port, 3000);

  const portsRes = await relayBridge.inspectPorts({ codespaceName: 'atax-dev-123' });
  assert.equal(portsRes.ports.length, 1);
  assert.equal(portsRes.ports[0].port, 3000);

  assert.equal(scrubTransportOutput('Bearer abcdefghijklmnopqrstuvwxyz123456'), '[REDACTED]');
  assert.ok(buildSshConnectionSpec({ codespaceName: 'atax-dev-123' }).ports_command.includes('gh codespace ports'));
});

// ---------------------------------------------------------------------------
// Area C: FMRL Orchestrator Plane Separation
// ---------------------------------------------------------------------------
test('Area C: FMRL orchestrator separates github_actions, github_codespaces, and github_fmrl without breaking 5-plane contract', () => {
  assert.deepEqual(Object.keys(GITHUB_EXECUTION_PLANES).sort(), [
    'github_actions',
    'github_codespaces',
    'github_fmrl',
  ]);
  assert.equal(Object.keys(FMRL_PLANES).length, 5);

  const accounts = [
    {
      provider: 'github',
      alias: 'DINILMUSICK',
      enabled: true,
      metadata: { plan_tier: 'free' },
      usageSnapshots: {},
      health: { ok: true, state: 'healthy', authVerified: true, consecutiveErrors: 0 },
    },
    {
      provider: 'circleci',
      alias: 'MAIN',
      enabled: true,
      metadata: {},
      usageSnapshots: {},
      health: { ok: true, state: 'healthy', authVerified: true, consecutiveErrors: 0 },
    },
  ];

  const csPlan = buildCodespacesWorkspacePlan(accounts, { repository: 'dinilmusick/ATAX', branch: 'feat/test' });
  assert.equal(csPlan.executionPlane, 'github_codespaces');
  assert.deepEqual(csPlan.distinctFrom, ['github_actions', 'github_fmrl']);
  assert.equal(csPlan.selectedAccount.provider, 'github');
  assert.equal(csPlan.selectedAccount.alias, 'DINILMUSICK');
  assert.equal(csPlan.approxFreeTierMonthlyHours, 60);
  assert.equal(csPlan.cleanupPolicy.strategy, 'stop_after_work_delete_after_72h');
  assert.equal(csPlan.cleanupPolicy.minDeleteAgeDays, 3);
  assert.equal(csPlan.cleanupPolicy.requireIndependent404Verification, true);
  assert.equal(csPlan.mcpInvocations.create.operation, 'atax_github_codespace_create');

  const fullPlan = buildFmrlCloudWorkspacePlan(accounts, { repository: 'dinilmusick/ATAX', branch: 'feat/test' });
  assert.equal(fullPlan.stages.length, 5);
  assert.equal(fullPlan.githubExecutionPlanes.github_codespaces.role, 'interactive_cloud_development');
  assert.equal(fullPlan.developmentWorkspace.executionPlane, 'github_codespaces');
  assert.equal(fullPlan.stages[0].selectedAccount.provider, 'circleci');
});

// ---------------------------------------------------------------------------
// Area D: Full Lifecycle, Mandatory 404 Cleanup Verification, Failure & Orphan Recovery
// ---------------------------------------------------------------------------
test('Area D: lifecycle executes all 11 stages, persists Supabase evidence, deletes on both success and failure, and rejects non-404 as deletion proof', async () => {
  assert.equal(CODESPACE_LIFECYCLE_STAGES.length, 11);

  // 1. Happy path: create -> Queued -> Available -> work -> PR -> CI -> deploy -> STOP (defer delete >= 72h) -> Supabase
  let stateSeq = ['Queued', 'Available'];
  let isStopped = false;
  let isDeleted = false;
  const persistedRecords = [];
  const fakeDb = {
    rpc: async (name, params) => {
      if (name === 'atax_mcp_routing_execution_record_v1') {
        persistedRecords.push(params.execution_in);
        return 'ev-1';
      }
      return null;
    },
  };
  const happyFetch = async (url, init = {}) => {
    const method = init.method || 'GET';
    if (method === 'POST' && String(url).endsWith('/codespaces')) {
      return Response.json({ name: 'atax-happy-1', state: 'Queued', created_at: new Date().toISOString() }, { status: 201 });
    }
    if (method === 'GET' && String(url).endsWith('/user/codespaces/atax-happy-1')) {
      if (isDeleted) return Response.json({ message: 'Not Found' }, { status: 404 });
      const next = stateSeq.shift() || 'Available';
      return Response.json({ name: 'atax-happy-1', state: next, created_at: new Date().toISOString() });
    }
    if (method === 'POST' && String(url).endsWith('/user/codespaces/atax-happy-1/stop')) {
      isStopped = true;
      return Response.json({ name: 'atax-happy-1', state: 'Shutdown' });
    }
    if (method === 'DELETE' && String(url).endsWith('/user/codespaces/atax-happy-1')) {
      isDeleted = true;
      return new Response(null, { status: 202 });
    }
    return new Response('Not found', { status: 404 });
  };

  const happy = await runCodespaceWorkspaceLifecycle({
    fetcher: happyFetch,
    token: 'ghp_lifecycle_token_1234567890',
    accountAlias: 'DINILMUSICK',
    principal: { id: 'owner-1' },
    db: fakeDb,
    taskId: 'task-42',
    repository: 'dinilmusick/ATAX',
    sleepFn: noopSleep,
    onWork: async () => ({ edited: true }),
    onCommitAndPr: async () => ({ pr: 2001 }),
    onCi: async () => ({ passed: true }),
    onDeployAndVerify: async () => ({ healthy: true }),
  });

  assert.equal(happy.ok, true);
  assert.equal(isStopped, true);
  assert.equal(isDeleted, false);
  assert.equal(happy.cleanup_policy, 'stop_and_retain_min_72h');
  assert.ok(happy.deletion_deferred_until);
  assert.equal(happy.cleanup_verified, true);
  assert.equal(happy.recovery_required, false);
  assert.equal(happy.supabase_evidence.persisted, true);
  assert.equal(persistedRecords.length, 1);
  assert.equal(persistedRecords[0].execution_mode, 'github_codespaces');

  // 2. Failure during work STILL triggers mandatory STOP (never immediate DELETE before 3 days)
  let failStopped = false;
  let failDeleted = false;
  const failWorkFetch = async (url, init = {}) => {
    const method = init.method || 'GET';
    if (method === 'POST' && String(url).endsWith('/codespaces')) {
      return Response.json({ name: 'atax-fail-1', state: 'Available', created_at: new Date().toISOString() }, { status: 201 });
    }
    if (method === 'GET' && String(url).endsWith('/user/codespaces/atax-fail-1')) {
      if (failDeleted) return Response.json({ message: 'Not Found' }, { status: 404 });
      return Response.json({ name: 'atax-fail-1', state: 'Available', created_at: new Date().toISOString() });
    }
    if (method === 'POST' && String(url).endsWith('/user/codespaces/atax-fail-1/stop')) {
      failStopped = true;
      return Response.json({ name: 'atax-fail-1', state: 'Shutdown' });
    }
    if (method === 'DELETE' && String(url).endsWith('/user/codespaces/atax-fail-1')) {
      failDeleted = true;
      return new Response(null, { status: 202 });
    }
    return new Response('Not found', { status: 404 });
  };

  const failedRun = await runCodespaceWorkspaceLifecycle({
    fetcher: failWorkFetch,
    token: 'ghp_lifecycle_token_1234567890',
    repository: 'dinilmusick/ATAX',
    sleepFn: noopSleep,
    onWork: async () => {
      throw new Error('Build failed inside Codespace');
    },
  });
  assert.equal(failedRun.ok, false);
  assert.equal(failedRun.failed_stage, 'EXECUTE_DEV_WORK');
  assert.equal(failStopped, true);
  assert.equal(failDeleted, false);
  assert.equal(failedRun.cleanup_verified, true);
  assert.equal(failedRun.recovery_required, false);

  // 3. NEVER mistake 403 or 429 for deletion proof
  const rateLimitedVerify = await verifyCodespaceDeleted({
    fetcher: async () => Response.json({ message: 'API rate limit exceeded' }, { status: 429 }),
    token: 'ghp_lifecycle_token_1234567890',
    name: 'atax-stuck-1',
    sleepFn: noopSleep,
  });
  assert.equal(rateLimitedVerify.verified, false);
  assert.equal(rateLimitedVerify.http_status, 429);

  // 4. Orphan reconciliation skips Codespaces < 3 days old (even if maxAgeMinutes=60) and reaps >= 3 days old
  const reaped = new Set();
  const orphanFetch = async (url, init = {}) => {
    const method = init.method || 'GET';
    if (method === 'GET' && String(url).startsWith('https://api.github.com/user/codespaces?')) {
      return Response.json({
        total_count: 3,
        codespaces: [
          { name: 'atax-orphan-old', display_name: 'atax-task-9', state: 'Shutdown', repository: { full_name: 'dinilmusick/ATAX' }, created_at: '2026-12-04T00:00:00Z', last_used_at: '2026-12-04T01:00:00Z' },
          { name: 'atax-orphan-young', display_name: 'atax-task-10', state: 'Shutdown', repository: { full_name: 'dinilmusick/ATAX' }, created_at: '2026-12-07T00:00:00Z', last_used_at: '2026-12-07T01:00:00Z' },
          { name: 'personal-ide-1', display_name: 'my-personal-dev', state: 'Shutdown', repository: { full_name: 'dinilmusick/ATAX' }, created_at: '2026-12-01T00:00:00Z', last_used_at: '2026-12-01T01:00:00Z' },
        ],
      });
    }
    if (method === 'DELETE' && String(url).endsWith('/user/codespaces/atax-orphan-old')) {
      reaped.add('atax-orphan-old');
      return new Response(null, { status: 202 });
    }
    if (method === 'GET' && String(url).endsWith('/user/codespaces/atax-orphan-old')) {
      return reaped.has('atax-orphan-old')
        ? Response.json({ message: 'Not Found' }, { status: 404 })
        : Response.json({ name: 'atax-orphan-old', state: 'Shutdown', created_at: '2026-12-04T00:00:00Z' });
    }
    return new Response('Not found', { status: 404 });
  };

  const reconciled = await reconcileOrphanCodespaces({
    fetcher: orphanFetch,
    token: 'ghp_lifecycle_token_1234567890',
    maxAgeMinutes: 60,
    nowMs: Date.parse('2026-12-08T00:00:00Z'),
    sleepFn: noopSleep,
  });
  assert.equal(reconciled.orphan_count, 1);
  assert.equal(reconciled.skipped_too_young_count, 1);
  assert.equal(reconciled.skipped_too_young[0].name, 'atax-orphan-young');
  assert.equal(reconciled.deleted_count, 1);
  assert.equal(reconciled.all_cleanup_verified, true);
  assert.equal(reaped.has('atax-orphan-old'), true);
  assert.equal(reaped.has('atax-orphan-young'), false);
  assert.equal(reaped.has('personal-ide-1'), false);

  // Ready poll handles failure terminal state cleanly
  const readyFail = await waitForCodespaceReady({
    fetcher: async () => Response.json({ name: 'atax-bad-1', state: 'Failed' }),
    token: 'ghp_lifecycle_token_1234567890',
    name: 'atax-bad-1',
    sleepFn: noopSleep,
  });
  assert.equal(readyFail.ready, false);
  assert.equal(readyFail.state, 'Failed');
});

// ---------------------------------------------------------------------------
// MCP Gateway: 7-tool surface preserved, operations discoverable & scope-gated
// ---------------------------------------------------------------------------
test('MCP Gateway: Codespaces tools live inside atax_module_settings without increasing the 7-tool public MCP surface', async () => {
  const token = 'codespaces-mcp-test-token-1234567890';
  const tokenSha = createHash('sha256').update(token).digest('hex');
  const env = {
    MCP_SHARED_TOKEN_SHA256: tokenSha,
    MCP_SHARED_SUBJECT: 'codespaces-tester',
    MCP_SHARED_SCOPES: 'atax:read atax:write atax:github:read atax:github:create atax:fmrl:execute',
    MCP_TOOL_SURFACE: 'modules',
    GH_KEY_DINILMUSICK: 'ghp_secret_codespaces_test_token_1234567890',
    CODESPACES_EXEC_BRIDGE_TOKEN: 'bridge_super_secret_token_1234567890',
  };
  const handleSessionRpc = createSessionBindingRpcHandler();
  const ledger = { rpc: async (n, p = {}) => { const o = handleSessionRpc(n, p); return o.handled ? o.value : { ok: true }; }, request: async () => [], skills: async () => [], skill: async () => null };
  const handler = createHandler(fetch, async (e) => ({ ...e, __ledgerDb: ledger }));

  const rpc = async (method, params = {}) => {
    const sessionId = 'gh-codespaces-session-1';
    if (method === 'tools/call') {
      await ensureTestWorkingBrainSession(handler, env, { token, sessionId, workspaceName: 'GitHub Codespaces Workspace' });
    }
    const res = await handler(
      new Request('https://atax.example/mcp', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}`, 'Mcp-Session-Id': sessionId },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
      }),
      env,
    );
    return res.json();
  };

  const listed = await rpc('tools/list');
  assert.equal(listed.result.tools.length, ATAX_MODULES.length);

  const ops = await rpc('tools/call', {
    name: 'atax_module_settings',
    arguments: { operation: 'operations.list', input: {} },
  });
  const opNames = ops.result.structuredContent.result.operations.map((o) => o.name);
  for (const expected of [
    'atax_github_codespace_create',
    'atax_github_codespace_list',
    'atax_github_codespace_machines',
    'atax_github_codespace_inspect',
    'atax_github_codespace_start',
    'atax_github_codespace_stop',
    'atax_github_codespace_delete',
    'atax_github_codespace_publish',
    'atax_github_codespace_exec',
    'atax_github_codespace_reconcile',
  ]) {
    assert.ok(opNames.includes(expected), `Expected ${expected} in atax_module_settings operations.list`);
  }

  assert.equal(CODESPACES_FREE_TIER_QUOTA.compute_core_hours_monthly, 120);
});

// ---------------------------------------------------------------------------
// Area F: Deterministic Local-Worker-First Preflight Guard on Codespaces Creation & FMRL Plan
// ---------------------------------------------------------------------------
test('Area F: atax_github_codespace_create deterministically blocks when an eligible online local worker is connected, and allows fallback or explicit override', async () => {
  const token = 'atax-codespaces-local-guard-token-abcdef123456';
  const tokenSha = createHash('sha256').update(token).digest('hex');
  const memStore = {
    workers: new Map([
      [
        'Monking-MacMini-1-darwin-x64',
        {
          worker_id: 'Monking-MacMini-1-darwin-x64',
          hostname: 'Monking-MacMini-1.local',
          platform: 'darwin',
          arch: 'x64',
          cpus: 4,
          status: 'idle',
          current_job_id: null,
          capabilities: ['git', 'node'],
          workspace_root: '/Users/dinil/atax-workspaces',
          last_heartbeat_at: new Date().toISOString(),
        },
      ],
    ]),
    jobs: new Map(),
    tokens: new Map(),
    enrollments: new Map(),
    listeners: new Set(),
  };

  let githubCreateCalls = 0;
  const mockFetch = async (url, init = {}) => {
    if (init.method === 'POST' && String(url).endsWith('/codespaces')) {
      githubCreateCalls += 1;
      return Response.json({ name: 'atax-fallback-cs-1', state: 'Queued' }, { status: 201 });
    }
    return new Response('Not found', { status: 404 });
  };

  const env = {
    MCP_SHARED_TOKEN_SHA256: tokenSha,
    MCP_SHARED_SUBJECT: 'codespaces-local-guard-tester',
    MCP_SHARED_SCOPES: 'atax:read atax:write atax:github:read atax:github:create atax:fmrl:execute',
    MCP_TOOL_SURFACE: 'modules',
    GH_KEY_DINILMUSICK: 'ghp_secret_codespaces_test_token_1234567890',
    __localWorkerMemoryStore: memStore,
  };
  const handleSessionRpc = createSessionBindingRpcHandler();
  const ledger = { rpc: async (n, p = {}) => { const o = handleSessionRpc(n, p); return o.handled ? o.value : { ok: true }; }, request: async () => [], skills: async () => [], skill: async () => null };
  const handler = createHandler(mockFetch, async (e) => ({ ...e, __ledgerDb: ledger }));

  const callOp = async (moduleName, operation, input = {}) => {
    const sessionId = 'gh-codespaces-session-2';
    await ensureTestWorkingBrainSession(handler, env, { token, sessionId, workspaceName: 'GitHub Codespaces Workspace 2' });
    const res = await handler(
      new Request('https://atax.example/mcp', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}`, 'Mcp-Session-Id': sessionId },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          method: 'tools/call',
          params: { name: moduleName, arguments: { operation, input } },
        }),
      }),
      env,
    );
    const body = await res.json();
    return body.result.structuredContent.result;
  };

  // 1. atax_capability_fmrl_plan defaults to cloud-first (minimizing local compute), selecting Codespaces when no Tier 2 sandbox is configured
  const fmrlPlan = await callOp('atax_module_skills', 'atax_capability_fmrl_plan', {
    repository: 'dinilmusick/ATAX',
    branch: 'main',
    workload_type: 'local_machine_cli',
  });
  assert.equal(fmrlPlan.cloud_first_applied, true);
  assert.equal(fmrlPlan.local_compute_minimized, true);
  assert.equal(fmrlPlan.localMachineWorkspace.selectedPlane, 'github_codespaces');
  assert.equal(fmrlPlan.recommendedExecutionRoute.selectedPlane, 'github_codespaces');

  // 1b. Explicit requires_local_only: true pins the online local worker
  const localOnlyPlan = await callOp('atax_module_skills', 'atax_capability_fmrl_plan', {
    repository: 'dinilmusick/ATAX',
    branch: 'main',
    workload_type: 'local_machine_cli',
    requires_local_only: true,
  });
  assert.equal(localOnlyPlan.localWorkerFirstReady, true);
  assert.equal(localOnlyPlan.localMachineWorkspace.selectedPlane, 'local_daemon');
  assert.equal(localOnlyPlan.localMachineWorkspace.selectedLocalWorker.worker_id, 'Monking-MacMini-1-darwin-x64');

  // 2. atax_github_codespace_create follows cloud-first by default even when a local worker is online
  const cloudFirst = await callOp('atax_module_settings', 'atax_github_codespace_create', {
    repository: 'dinilmusick/ATAX',
    ref: 'main',
  });
  assert.equal(githubCreateCalls, 1);
  assert.equal(cloudFirst.cloud_first_applied, true);
  assert.equal(cloudFirst.local_compute_minimized, true);
  assert.equal(cloudFirst.service_tier, 'scarce_interactive_cloud');
  assert.equal(cloudFirst.local_worker_preflight.fallback_reason, 'cloud_first_local_compute_minimized');
  assert.equal(cloudFirst.codespace.name, 'atax-fallback-cs-1');

  // 3. Explicit allow_when_local_worker_online: false opts into blocking when a local worker is online
  const blocked = await callOp('atax_module_settings', 'atax_github_codespace_create', {
    repository: 'dinilmusick/ATAX',
    ref: 'main',
    allow_when_local_worker_online: false,
  });
  assert.equal(blocked.created, false);
  assert.equal(blocked.blocked_by_local_worker_priority, true);
  assert.equal(blocked.codespaces_tokens_saved, true);
  assert.equal(blocked.recommended_local_worker.worker_id, 'Monking-MacMini-1-darwin-x64');
  assert.equal(blocked.recommended_invocation.operation, 'atax_compute_local_job_submit');
  assert.equal(githubCreateCalls, 1);

  // 4. When local worker goes offline, Codespace creation proceeds cleanly
  memStore.workers.get('Monking-MacMini-1-darwin-x64').status = 'offline';
  const fallback = await callOp('atax_module_settings', 'atax_github_codespace_create', {
    repository: 'dinilmusick/ATAX',
    ref: 'main',
  });
  assert.equal(githubCreateCalls, 2);
  assert.equal(fallback.local_worker_preflight.fallback_reason, 'no_online_local_worker');
  assert.equal(fallback.codespace.name, 'atax-fallback-cs-1');
});
