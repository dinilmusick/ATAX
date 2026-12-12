import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';

import {
  buildIsolatedAppEnv,
  evaluateEffectiveConfiguration,
  isValidAppStateTransition,
  isPublicGatewaySubpathAllowed,
  validateEndpointDeclaration,
  selectHealthyEndpointInstance,
  validateAppDeploySpec,
  validateDesiredRemoteConfig,
  validatePrivilegedHelperRequest,
} from '../../shared/atax-remote-contracts.mjs';
import { createRemoteConfigAgent, saveLocalPolicyCeiling } from '../../local-worker/remote-config-agent.mjs';
import {
  callPrivilegedHelper,
  startPrivilegedHelperServer,
} from '../../local-worker/macos-privileged-helper.mjs';
import { launchNativeMacApp, listInstalledLinuxApps } from '../../local-worker/native-app-manager.mjs';
import { createAppSupervisor } from '../../local-worker/app-supervisor.mjs';
import { createRemoteControlStore } from './remote-control-store.mjs';
import { createLocalWorkerStore } from './local-worker-store.mjs';
import { handleLocalWorkerRequest } from './local-worker-routes.mjs';
import { ataxRemoteTools, localWorkerTools } from './local-worker-tools.mjs';

function makeEnv() {
  return {
    ATAX_LOCAL_WORKER_TOKEN: 'remote-test-token-abcdef123456',
    MCP_SHARED_TOKEN_SHA256: crypto.createHash('sha256').update('owner-mcp-secret-token').digest('hex'),
    __localWorkerMemoryStore: { workers: new Map(), jobs: new Map() },
  };
}

function makeFakeAuth(env) {
  return async (req) => {
    const auth = req.headers.get('authorization') || '';
    if (auth === 'Bearer owner-mcp-secret-token') {
      return { id: 'owner-1', authMethod: 'shared', scopes: new Set(['atax:read', 'atax:write', '*']) };
    }
    if (auth === 'Bearer reader-token') {
      return { id: 'reader-1', authMethod: 'jwt', scopes: new Set(['atax:read']) };
    }
    return null;
  };
}

function createTempGitAppRepo(baseDir, appJsSource) {
  const repoDir = path.join(baseDir, 'sample-app-repo');
  fs.mkdirSync(repoDir, { recursive: true });
  fs.writeFileSync(path.join(repoDir, 'server.mjs'), appJsSource, 'utf8');
  execFileSync('git', ['init', '-b', 'main'], { cwd: repoDir, stdio: 'ignore' });
  execFileSync('git', ['config', 'user.email', 'test@atax.local'], { cwd: repoDir, stdio: 'ignore' });
  execFileSync('git', ['config', 'user.name', 'ATAX Test'], { cwd: repoDir, stdio: 'ignore' });
  execFileSync('git', ['add', '.'], { cwd: repoDir, stdio: 'ignore' });
  execFileSync('git', ['commit', '-m', 'init'], { cwd: repoDir, stdio: 'ignore' });
  return repoDir;
}

test('1. Schema validation rejects invalid config, path traversal, disallowed ports, and arbitrary shell helper ops', () => {
  const ok = validateDesiredRemoteConfig(
    {
      schemaVersion: 1,
      workerId: 'Monking-MacMini-1',
      revision: 2,
      accessMode: 'trusted_machine',
      workspaceRoots: ['/Users/dinil/atax-workspaces'],
      additionalAuthorizedDirs: ['/Users/dinil/projects'],
      endpointExposurePolicy: { enabled: true, allowedPorts: [3100, 4100] },
      privilegedHelperPolicy: { enabled: true, allowedOperations: ['health_ping', 'service_restart'] },
    },
    'Monking-MacMini-1'
  );
  assert.equal(ok.valid, true);
  assert.equal(ok.config.accessMode, 'trusted_machine');

  const bad = validateDesiredRemoteConfig(
    {
      schemaVersion: 99,
      workerId: 'wrong-machine',
      revision: 0,
      accessMode: 'root_shell',
      workspaceRoots: ['relative/path', '/tmp/../etc'],
      endpointExposurePolicy: { allowedPorts: [80] },
      privilegedHelperPolicy: { enabled: true, allowedOperations: ['bash_exec'] },
    },
    'Monking-MacMini-1'
  );
  assert.equal(bad.valid, false);
  assert.ok(bad.errors.some((e) => e.includes('schemaVersion')));
  assert.ok(bad.errors.some((e) => e.includes('does not match expected')));
  assert.ok(bad.errors.some((e) => e.includes('accessMode')));
  assert.ok(bad.errors.some((e) => e.includes('Invalid directory path')));
  assert.ok(bad.errors.some((e) => e.includes('Invalid TCP port')));
  assert.ok(bad.errors.some((e) => e.includes('Disallowed privileged helper operation')));
});

test('2. Local hard-deny, OS boundaries, and TCC/FDA precedence always win over central desired config', () => {
  const validated = validateDesiredRemoteConfig({
    workerId: 'mac-mini-1',
    revision: 3,
    accessMode: 'trusted_machine',
    workspaceRoots: ['/Users/dinil/atax-workspaces', '/Users/dinil/secrets'],
    additionalAuthorizedDirs: ['/Users/dinil/work'],
    nativeAppPolicy: {
      enabled: true,
      allowlist: [{ appId: 'xcode', name: 'Xcode', bundleId: 'com.apple.dt.Xcode', path: '/Applications/Xcode.app' }],
    },
    privilegedHelperPolicy: { enabled: true, allowedOperations: ['service_restart', 'diagnostics_collect'] },
  });
  assert.equal(validated.valid, true);

  // Case A: local machine has NOT opted into trusted_machine or native apps, and hard-denies /Users/dinil/secrets
  const evalA = evaluateEffectiveConfiguration(
    validated.config,
    {
      allowTrustedMachine: false,
      allowNativeApps: false,
      allowPrivilegedHelper: false,
      hardDeniedDirs: ['/Users/dinil/secrets'],
    },
    { platform: 'darwin', arch: 'x64', hasGuiSession: true, fullDiskAccess: 'denied', helperInstalled: false }
  );
  assert.equal(evalA.effectiveConfig.accessMode, 'restricted_application');
  assert.deepEqual(evalA.effectiveConfig.workspaceRoots, ['/Users/dinil/atax-workspaces']);
  assert.deepEqual(evalA.effectiveConfig.additionalAuthorizedDirs, []);
  assert.equal(evalA.effectiveConfig.nativeAppPolicy.enabled, false);
  assert.equal(evalA.effectiveConfig.privilegedHelperPolicy.enabled, false);
  assert.ok(evalA.permissionReport.pendingOwnerApproval.some((p) => p.capability === 'trusted_machine'));
  assert.ok(evalA.permissionReport.deniedReasons.some((r) => r.includes('/Users/dinil/secrets')));

  // Case B: local machine opts into trusted_machine on macOS, but FDA is denied — must report honestly, never claim granted
  const evalB = evaluateEffectiveConfiguration(
    validated.config,
    { allowTrustedMachine: true, allowNativeApps: true, allowPrivilegedHelper: true },
    { platform: 'darwin', arch: 'arm64', hasGuiSession: true, fullDiskAccess: 'denied', helperInstalled: false, helperReachable: false }
  );
  assert.equal(evalB.effectiveConfig.accessMode, 'trusted_machine');
  assert.ok(evalB.permissionReport.pendingOwnerApproval.some((p) => p.capability === 'macos_full_disk_access'));
  assert.ok(evalB.permissionReport.pendingOwnerApproval.some((p) => p.capability === 'privileged_helper_install'));
});

test('3. Remote Config Agent handles revision ordering, duplicate delivery, atomic apply, LKG rollback, and restart reconciliation', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'atax-cfg-agent-'));
  const policyFile = path.join(tmpDir, 'local-policy.json');
  saveLocalPolicyCeiling(policyFile, { allowTrustedMachine: true, allowAppHosting: true });

  let failNextApply = false;
  const agent = createRemoteConfigAgent({
    workerId: 'mac-mini-1',
    workspaceRoot: tmpDir,
    localPolicyFile: policyFile,
    inspectCapabilities: () => ({ platform: 'darwin', arch: 'x64', hasGuiSession: true, fullDiskAccess: 'granted' }),
    onConfigApplied: async () => {
      if (failNextApply) throw new Error('Simulated disk/apply fault');
    },
  });

  // Apply rev 1
  const r1 = await agent.applyDesiredConfig({
    workerId: 'mac-mini-1',
    revision: 1,
    accessMode: 'restricted_application',
    workspaceRoots: [tmpDir],
  });
  assert.equal(r1.applied, true);
  assert.equal(r1.report.appliedRevision, 1);

  // Duplicate rev 1 is idempotent no-op
  const r1Dup = await agent.applyDesiredConfig({
    workerId: 'mac-mini-1',
    revision: 1,
    accessMode: 'restricted_application',
    workspaceRoots: [tmpDir],
  });
  assert.equal(r1Dup.skipped, true);

  // Apply rev 2 succeeds
  const r2 = await agent.applyDesiredConfig({
    workerId: 'mac-mini-1',
    revision: 2,
    accessMode: 'trusted_machine',
    workspaceRoots: [tmpDir],
  });
  assert.equal(r2.applied, true);
  assert.equal(agent.getAppliedRevision(), 2);

  // Stale rev 1 is ignored
  const r1Stale = await agent.applyDesiredConfig({ workerId: 'mac-mini-1', revision: 1, workspaceRoots: [tmpDir] });
  assert.equal(r1Stale.skipped, true);
  assert.equal(agent.getAppliedRevision(), 2);

  // Faulty rev 3 retains last-known-good rev 2
  failNextApply = true;
  const r3Fail = await agent.applyDesiredConfig({
    workerId: 'mac-mini-1',
    revision: 3,
    accessMode: 'restricted_application',
    workspaceRoots: [tmpDir],
  });
  assert.equal(r3Fail.applied, false);
  assert.equal(r3Fail.retainedLastKnownGood, true);
  assert.equal(r3Fail.report.applyStatus, 'failed');
  assert.equal(r3Fail.report.lastKnownGoodRevision, 2);
  assert.equal(agent.getCurrentEffectiveConfig().accessMode, 'trusted_machine');

  // Wrong target workerId rejected
  failNextApply = false;
  const wrongTarget = await agent.applyDesiredConfig({
    workerId: 'other-worker',
    revision: 4,
    workspaceRoots: [tmpDir],
  });
  assert.equal(wrongTarget.applied, false);
  assert.equal(wrongTarget.report.applyStatus, 'rejected');

  // Restart reconciliation: new agent instance reloads persisted rev 2 from disk
  const restartedAgent = createRemoteConfigAgent({
    workerId: 'mac-mini-1',
    workspaceRoot: tmpDir,
    localPolicyFile: policyFile,
    inspectCapabilities: () => ({ platform: 'darwin', arch: 'x64', hasGuiSession: true, fullDiskAccess: 'granted' }),
  });
  assert.equal(restartedAgent.getAppliedRevision(), 2);
  assert.equal(restartedAgent.getCurrentEffectiveConfig().accessMode, 'trusted_machine');

  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test('4. Privileged helper enforces HMAC authentication, narrow operation allowlist, and blocks arbitrary shell', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'atax-helper-'));
  const socketPath = path.join(tmpDir, 'helper.sock');
  const token = crypto.randomBytes(24).toString('hex');
  const preparedDir = path.join(tmpDir, 'prepared-workspace');

  const srv = await startPrivilegedHelperServer({
    socketPath,
    token,
    allowedOperations: ['health_ping', 'diagnostics_collect', 'dir_ownership_prepare'],
  });

  try {
    // Valid ping & diagnostics
    const ping = await callPrivilegedHelper({ socketPath, token, operation: 'health_ping' });
    assert.equal(ping.ok, true);
    assert.ok(ping.version);

    const prep = await callPrivilegedHelper({
      socketPath,
      token,
      operation: 'dir_ownership_prepare',
      params: { path: preparedDir },
    });
    assert.equal(prep.ok, true);
    assert.equal(fs.existsSync(preparedDir), true);

    // Invalid token rejected
    const badAuth = await callPrivilegedHelper({ socketPath, token: 'wrong-token-1234567890', operation: 'health_ping' });
    assert.equal(badAuth.ok, false);
    assert.match(badAuth.error, /Invalid IPC authentication/i);

    // Arbitrary shell operation rejected
    const shellAttempt = await callPrivilegedHelper({
      socketPath,
      token,
      operation: 'shell_exec',
      params: { cmd: 'whoami' },
    });
    assert.equal(shellAttempt.ok, false);
    assert.match(shellAttempt.error, /Arbitrary shell execution is forbidden/i);

    // System root directory rejected
    const rootAttempt = validatePrivilegedHelperRequest({
      operation: 'dir_ownership_prepare',
      params: { path: '/etc' },
    });
    assert.equal(rootAttempt.valid, false);
  } finally {
    await srv.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('5. Credential/env isolation blocks Remote, MCP, Supabase, and provider secrets from hosted apps', () => {
  const hostEnv = {
    PATH: '/usr/bin:/bin',
    HOME: '/Users/dinil',
    ATAX_WORKER_TOKEN: 'super-secret-worker-token',
    ATAX_SUPABASE_SECRET_KEY: 'sb_secret_do_not_leak',
    MCP_SHARED_TOKEN: 'mcp-secret',
    GITHUB_TOKEN: 'ghp_secret',
  };
  const isolated = buildIsolatedAppEnv(
    {
      PORT: '4321',
      APP_MODE: 'bridge',
      ATAX_WORKER_TOKEN: 'attempted-override',
      SUPABASE_SERVICE_ROLE_KEY: 'attempted-leak',
    },
    hostEnv
  );
  assert.equal(isolated.PORT, '4321');
  assert.equal(isolated.APP_MODE, 'bridge');
  assert.equal(isolated.PATH, '/usr/bin:/bin');
  assert.equal(isolated.ATAX_WORKER_TOKEN, undefined);
  assert.equal(isolated.ATAX_SUPABASE_SECRET_KEY, undefined);
  assert.equal(isolated.MCP_SHARED_TOKEN, undefined);
  assert.equal(isolated.GITHUB_TOKEN, undefined);
  assert.equal(isolated.SUPABASE_SERVICE_ROLE_KEY, undefined);

  const badSpec = validateAppDeploySpec({
    appId: 'gig-bridge',
    workerId: 'mac-mini-1',
    repoUrl: 'https://github.com/ataversebydinil/atax-cap-freelance-gig-bridge.git',
    startCmd: 'node src/server.mjs',
    env: { ATAX_WORKER_TOKEN: 'leak' },
  });
  assert.equal(badSpec.valid, false);
  assert.ok(badSpec.errors.some((e) => e.includes('Forbidden daemon/secret')));
});

test('6. Native macOS app manager enforces allowlist, .app path, bundleId, codesign, and honest GUI/platform reporting', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'atax-native-'));
  const fakeAppDir = path.join(tmpDir, 'Applications', 'DemoTool.app', 'Contents');
  fs.mkdirSync(fakeAppDir, { recursive: true });
  fs.writeFileSync(
    path.join(fakeAppDir, 'Info.plist'),
    '<plist><dict><key>CFBundleIdentifier</key><string>com.atax.DemoTool</string></dict></plist>',
    'utf8'
  );
  const appPath = path.join(tmpDir, 'Applications', 'DemoTool.app');

  const effectiveConfig = {
    nativeAppPolicy: {
      enabled: true,
      allowlist: [
        {
          appId: 'demo-tool',
          name: 'DemoTool',
          bundleId: 'com.atax.DemoTool',
          path: appPath,
          teamId: 'TEAM12345',
          requireCodeSign: true,
        },
      ],
    },
  };

  // Unsupported OS (Windows) rejected honestly
  const onWindows = await launchNativeMacApp(
    { appId: 'demo-tool' },
    { effectiveConfig, machineCapabilities: { hasGuiSession: true }, platform: 'win32', homeDir: tmpDir }
  );
  assert.equal(onWindows.ok, false);
  assert.equal(onWindows.status, 'unsupported_platform');

  // Headless macOS reports requires_interactive_session
  const headless = await launchNativeMacApp(
    { appId: 'demo-tool' },
    { effectiveConfig, machineCapabilities: { hasGuiSession: false }, platform: 'darwin', homeDir: tmpDir }
  );
  assert.equal(headless.ok, false);
  assert.equal(headless.status, 'requires_interactive_session');

  // Valid macOS Aqua launch with verified bundleId + codesign
  const launchedArgs = [];
  const okLaunch = await launchNativeMacApp(
    { appId: 'demo-tool', args: ['--open'] },
    {
      effectiveConfig,
      machineCapabilities: { hasGuiSession: true },
      platform: 'darwin',
      homeDir: tmpDir,
      execFn: (bin) => {
        if (bin === 'plutil') return 'com.atax.DemoTool\n';
        if (bin === 'codesign') return 'Identifier=com.atax.DemoTool\nTeamIdentifier=TEAM12345\nAuthority=Developer ID\n';
        return '';
      },
      spawnFn: (bin, args) => {
        launchedArgs.push([bin, args]);
        return { unref() {} };
      },
    }
  );
  assert.equal(okLaunch.ok, true);
  assert.equal(okLaunch.status, 'launched');
  assert.equal(okLaunch.exposesHttpApi, false);
  assert.equal(launchedArgs[0][0], 'open');
  assert.deepEqual(launchedArgs[0][1], ['-b', 'com.atax.DemoTool', '--args', '--open']);

  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test('7. Persistent App Supervisor: lifecycle transitions, health check, env isolation, crash recovery, stop & cleanup', async () => {
  assert.equal(isValidAppStateTransition('provisioning', 'starting'), true);
  assert.equal(isValidAppStateTransition('starting', 'running'), true);
  assert.equal(isValidAppStateTransition('stopped', 'running'), false);

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'atax-supervisor-'));
  const portServer = http.createServer();
  await new Promise((r) => portServer.listen(0, '127.0.0.1', r));
  const appPort = portServer.address().port;
  await new Promise((r) => portServer.close(r));

  const repoDir = createTempGitAppRepo(
    tmpDir,
    `
import http from 'node:http';
const port = Number(process.env.PORT);
const server = http.createServer((req, res) => {
  if (req.url === '/health') {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ ok: true, leaked: Boolean(process.env.ATAX_WORKER_TOKEN) }));
    return;
  }
  if (req.url === '/crash') {
    res.writeHead(200);
    res.end('crashing');
    setTimeout(() => process.exit(1), 20);
    return;
  }
  res.writeHead(200, { 'content-type': 'application/json' });
  res.end(JSON.stringify({ app: 'supervised-demo' }));
});
server.listen(port, '127.0.0.1');
`
  );

  const reportedStates = [];
  const registeredEndpoints = [];
  const deregistered = [];

  const supervisor = createAppSupervisor({
    workerId: 'mac-mini-1',
    workspaceRoot: tmpDir,
    hostEnv: { ...process.env, ATAX_WORKER_TOKEN: 'MUST_NOT_LEAK_TOKEN' },
    getEffectiveConfig: () => ({
      appHostingPolicy: { enabled: true, maxConcurrentApps: 5, allowAutoRestart: true, maxRestartsPerWindow: 2, restartWindowSeconds: 60, deniedEnvKeys: [] },
      endpointExposurePolicy: { enabled: true, allowLocalhostOnly: true, requireHealthCheck: true, maxEndpointsPerApp: 4 },
    }),
    reportAppState: async (_id, patch) => {
      reportedStates.push(patch.state);
    },
    registerEndpoint: async (ep) => {
      registeredEndpoints.push(ep);
      return { endpoint_id: `rep_${ep.instanceId}_${ep.name}` };
    },
    deregisterEndpoints: async (id) => {
      deregistered.push(id);
    },
  });

  const spec = {
    instance_id: 'rapp_test01',
    app_id: 'demo-bridge',
    worker_id: 'mac-mini-1',
    repo_url: repoDir,
    repo_name: 'demo-bridge',
    ref: 'main',
    install_cmd: '',
    build_cmd: '',
    start_cmd: `${process.execPath} server.mjs`,
    working_subdir: '',
    port: appPort,
    health_path: '/health',
    env: { CUSTOM_FLAG: '1' },
    declared_endpoints: [
      { name: 'http', protocol: 'http', localHost: '127.0.0.1', localPort: appPort, basePath: '/', healthPath: '/health', discoveryMethod: 'declared' },
    ],
    desired_state: 'running',
    deploy_revision: 1,
  };

  try {
    await supervisor.reconcileInstance(spec);
    const rec = supervisor.getInstance('rapp_test01');
    assert.equal(rec.state, 'running');
    assert.equal(registeredEndpoints.length, 1);
    assert.equal(registeredEndpoints[0].verified, true);

    // Verify env isolation directly from running HTTP app
    const healthRes = await fetch(`http://127.0.0.1:${appPort}/health`).then((r) => r.json());
    assert.equal(healthRes.ok, true);
    assert.equal(healthRes.leaked, false);

    // Verify persisted state file exists for daemon-restart reconciliation
    const persisted = supervisor.readPersistedState();
    assert.equal(persisted.instances.rapp_test01.state, 'running');

    // Trigger unexpected crash -> supervisor auto-restarts
    await fetch(`http://127.0.0.1:${appPort}/crash`).catch(() => {});
    await new Promise((r) => setTimeout(r, 1500));
    assert.ok(rec.restartCount >= 1, 'Expected supervisor to detect crash and increment restartCount');
    assert.equal(rec.state, 'running');

    // Stop & remove cleans up process, endpoints, and directory
    await supervisor.reconcileInstance({ ...spec, desired_state: 'removed' });
    assert.equal(supervisor.getInstance('rapp_test01'), null);
    assert.ok(deregistered.includes('rapp_test01'));
  } finally {
    await supervisor.shutdownAll();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('8. Control plane: idempotent config updates, rollback, anti-spoofing, and multi-instance load-balanced gateway routing', async () => {
  const env = makeEnv();
  const authenticate = makeFakeAuth(env);
  const workerStore = createLocalWorkerStore(env, fetch);
  const controlStore = createRemoteControlStore(env, fetch);

  await workerStore.registerWorker({ workerId: 'mac-mini-1', hostname: 'mac1', platform: 'darwin', arch: 'x64' });
  await workerStore.registerWorker({ workerId: 'mac-mini-2', hostname: 'mac2', platform: 'darwin', arch: 'arm64' });

  // Config update + idempotency replay + rollback
  const u1 = await controlStore.updateDesiredConfig(
    'mac-mini-1',
    { accessMode: 'trusted_machine', workspaceRoots: ['/Users/dinil/atax-workspaces'] },
    { actor: 'owner-1', idempotencyKey: 'idem-rev-1' }
  );
  assert.equal(u1.config.revision, 1);
  assert.equal(u1.idempotentReplay, false);

  const u1Replay = await controlStore.updateDesiredConfig(
    'mac-mini-1',
    { accessMode: 'trusted_machine' },
    { actor: 'owner-1', idempotencyKey: 'idem-rev-1' }
  );
  assert.equal(u1Replay.idempotentReplay, true);
  assert.equal(u1Replay.config.revision, 1);

  const u2 = await controlStore.updateDesiredConfig(
    'mac-mini-1',
    { accessMode: 'restricted_application' },
    { actor: 'owner-1' }
  );
  assert.equal(u2.config.revision, 2);

  const rb = await controlStore.rollbackDesiredConfig('mac-mini-1', 1, { actor: 'owner-1' });
  assert.equal(rb.config.revision, 3);
  assert.equal(rb.config.access_mode, 'trusted_machine');

  // Deploy 2 instances of the same app on 2 different Remotes
  const inst1 = await controlStore.deployAppInstance({
    appId: 'freelance-gig-bridge',
    workerId: 'mac-mini-1',
    repoUrl: 'https://github.com/ataversebydinil/atax-cap-freelance-gig-bridge.git',
    startCmd: 'node src/server.mjs',
    port: 4101,
  }, { actor: 'owner-1' });
  const inst2 = await controlStore.deployAppInstance({
    appId: 'freelance-gig-bridge',
    workerId: 'mac-mini-2',
    repoUrl: 'https://github.com/ataversebydinil/atax-cap-freelance-gig-bridge.git',
    startCmd: 'node src/server.mjs',
    port: 4102,
  }, { actor: 'owner-1' });

  // Anti-spoofing: mac-mini-2 cannot register an endpoint for mac-mini-1's instance
  await assert.rejects(
    () =>
      controlStore.registerEndpoint('mac-mini-2', {
        instanceId: inst1.instance_id,
        appId: 'freelance-gig-bridge',
        name: 'http',
        localPort: 4101,
        verified: true,
        healthStatus: 'healthy',
      }),
    /Endpoint spoofing rejected/i
  );

  // Legitimate verified registrations on both Remotes
  const ep1 = await controlStore.registerEndpoint('mac-mini-1', {
    instanceId: inst1.instance_id,
    appId: 'freelance-gig-bridge',
    name: 'http',
    localPort: 4101,
    verified: true,
    healthStatus: 'healthy',
  });
  const ep2 = await controlStore.registerEndpoint('mac-mini-2', {
    instanceId: inst2.instance_id,
    appId: 'freelance-gig-bridge',
    name: 'http',
    localPort: 4102,
    verified: true,
    healthStatus: 'healthy',
  });

  // Unauthenticated gateway request is rejected (401)
  const unauthRes = await handleLocalWorkerRequest(
    new Request('https://atax.example/api/remote/gateway/freelance-gig-bridge/health', { method: 'GET' }),
    env,
    fetch,
    authenticate,
    null
  );
  assert.equal(unauthRes.status, 401);

  // Simulate outbound SSE listener for both Remotes answering relayed gateway requests
  const seenHeaders = [];
  const unsub = workerStore.subscribe((evt) => {
    if (evt.table !== 'atax_remote_gateway_request') return;
    seenHeaders.push(evt.record.headers);
    const replyBody = JSON.stringify({ servedBy: evt.record.workerId, path: evt.record.path });
    controlStore.completeGatewayResponse(evt.record.workerId, evt.record.requestId, {
      status: 200,
      headers: { 'content-type': 'application/json' },
      bodyBase64: Buffer.from(replyBody).toString('base64'),
    });
  });

  try {
    const gw1 = await handleLocalWorkerRequest(
      new Request('https://atax.example/api/remote/gateway/freelance-gig-bridge/mcp', {
        method: 'POST',
        headers: { authorization: 'Bearer owner-mcp-secret-token', 'content-type': 'application/json' },
        body: JSON.stringify({ ping: 1 }),
      }),
      env,
      fetch,
      authenticate,
      null
    );
    assert.equal(gw1.status, 200);
    const b1 = await gw1.json();

    const gw2 = await handleLocalWorkerRequest(
      new Request('https://atax.example/api/remote/gateway/freelance-gig-bridge/mcp', {
        method: 'POST',
        headers: { authorization: 'Bearer owner-mcp-secret-token', 'content-type': 'application/json' },
        body: JSON.stringify({ ping: 2 }),
      }),
      env,
      fetch,
      authenticate,
      null
    );
    assert.equal(gw2.status, 200);
    const b2 = await gw2.json();

    // Load balanced across both Remotes, and caller Authorization header was stripped
    assert.notEqual(b1.servedBy, b2.servedBy);
    assert.equal(seenHeaders[0].authorization, undefined);

    // Mark ep2 unhealthy -> all subsequent traffic routes only to mac-mini-1
    await controlStore.updateEndpointHealth('mac-mini-2', ep2.endpoint_id, { healthStatus: 'unhealthy' });
    const sel = selectHealthyEndpointInstance([ep1, { ...ep2, health_status: 'unhealthy' }], new Set(['mac-mini-1', 'mac-mini-2']), 0);
    assert.equal(sel.eligibleCount, 1);
    assert.equal(sel.selected.worker_id, 'mac-mini-1');

    // Mark mac-mini-1 offline -> 0 routable endpoints -> gateway returns 503
    await workerStore.heartbeatWorker('mac-mini-1', { status: 'offline' });
    const gwOffline = await handleLocalWorkerRequest(
      new Request('https://atax.example/api/remote/gateway/freelance-gig-bridge/health', {
        method: 'GET',
        headers: { authorization: 'Bearer owner-mcp-secret-token' },
      }),
      env,
      fetch,
      authenticate,
      null
    );
    assert.equal(gwOffline.status, 503);
  } finally {
    unsub();
  }
});

test('9. MCP management tools enforce caller authorization and SQL migration defines all durable tables', async () => {
  const env = makeEnv();
  const cfgUpdate = ataxRemoteTools.find((t) => t.name === 'atax_compute_remote_config_update');
  const cfgGet = ataxRemoteTools.find((t) => t.name === 'atax_compute_remote_config_get');
  assert.ok(cfgUpdate && cfgGet);

  // Unauthenticated / read-only caller cannot mutate config
  await assert.rejects(
    () => cfgUpdate.invoke({ workerId: 'mac-mini-1', accessMode: 'trusted_machine' }, null, null, { env, fetcher: fetch }),
    /Authenticated caller principal is required/i
  );
  await assert.rejects(
    () =>
      cfgUpdate.invoke(
        { workerId: 'mac-mini-1', accessMode: 'trusted_machine' },
        null,
        { id: 'reader-1', scopes: new Set(['atax:read']) },
        { env, fetcher: fetch }
      ),
    /lacks atax:write scope/i
  );

  // Authorized owner mutation succeeds
  const res = await cfgUpdate.invoke(
    { workerId: 'mac-mini-1', accessMode: 'trusted_machine' },
    null,
    { id: 'owner-1', authMethod: 'shared', scopes: new Set(['atax:read', 'atax:write']) },
    { env, fetcher: fetch }
  );
  assert.equal(res.ok, true);
  assert.equal(res.revision, 1);

  const got = await cfgGet.invoke({ workerId: 'mac-mini-1' }, null, { id: 'owner-1' }, { env, fetcher: fetch });
  assert.equal(got.desiredRevision, 1);
  assert.equal(got.inSync, false); // Supabase write alone is not proof Remote applied it!

  // Legacy aliases preserved
  assert.equal(localWorkerTools.length, 8);
  assert.ok(ataxRemoteTools.length >= 18);

  // Migration file defines all 6 control-plane tables with RLS and Realtime
  const migrationSql = fs.readFileSync(
    path.resolve(process.cwd(), 'supabase/migrations/20261210190000_atax_remote_control_plane.sql'),
    'utf8'
  );
  for (const tbl of [
    'atax_remote_configs',
    'atax_remote_config_revisions',
    'atax_remote_effective_states',
    'atax_remote_app_instances',
    'atax_remote_endpoints',
    'atax_remote_audit_logs',
  ]) {
    assert.ok(migrationSql.includes(`create table if not exists public.${tbl}`), `Missing table ${tbl}`);
    assert.ok(migrationSql.includes(`alter table public.${tbl} enable row level security`), `Missing RLS on ${tbl}`);
  }
});

test('Vault-brokered git-auth endpoint resolves verified GitHub token for enrolled Remote only', async () => {
  const { handleLocalWorkerRequest } = await import('./local-worker-routes.mjs');
  const workerToken = 'atax_lw_test_git_auth_token_1234567890';
  const env = {
    ATAX_LOCAL_WORKER_TOKEN: workerToken,
    GH_KEY_DINILMUSICK: 'ghp_wrong_account_token',
    GH_KEY_THESHROOMROOM: 'ghp_right_private_repo_token',
  };
  const fetcher = async (url, init) => {
    if (String(url) === 'https://api.github.com/repos/ataversebydinil/atax-cap-freelance-gig-bridge') {
      const auth = init?.headers?.authorization || '';
      if (auth === 'Bearer ghp_right_private_repo_token') {
        return new Response(JSON.stringify({ full_name: 'ataversebydinil/atax-cap-freelance-gig-bridge', private: true }), { status: 200 });
      }
      return new Response(JSON.stringify({ message: 'Not Found' }), { status: 404 });
    }
    return new Response('not found', { status: 404 });
  };

  const unauthReq = new Request('https://atax.example.com/api/remote/git-auth', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      workerId: 'mac-mini-1',
      repoUrl: 'https://github.com/ataversebydinil/atax-cap-freelance-gig-bridge.git',
    }),
  });
  const unauthRes = await handleLocalWorkerRequest(unauthReq, env, fetcher);
  assert.equal(unauthRes.status, 401);

  const authReq = new Request('https://atax.example.com/api/remote/git-auth', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      authorization: `Bearer ${workerToken}`,
    },
    body: JSON.stringify({
      workerId: 'mac-mini-1',
      repoUrl: 'https://github.com/ataversebydinil/atax-cap-freelance-gig-bridge.git',
    }),
  });
  const authRes = await handleLocalWorkerRequest(authReq, env, fetcher);
  assert.equal(authRes.status, 200);
  assert.equal(authRes.headers.get('cache-control'), 'no-store');
  const data = await authRes.json();
  assert.equal(data.ok, true);
  assert.equal(data.authenticated, true);
  assert.equal(data.accountAlias, 'THESHROOMROOM');
  assert.equal(data.host, 'https://github.com/');
  assert.ok(data.extraHeader.startsWith('AUTHORIZATION: basic '));
  const decoded = Buffer.from(data.extraHeader.replace('AUTHORIZATION: basic ', ''), 'base64').toString('utf8');
  assert.equal(decoded, 'x-access-token:ghp_right_private_repo_token');

  const nonGhReq = new Request('https://atax.example.com/api/remote/git-auth', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      authorization: `Bearer ${workerToken}`,
    },
    body: JSON.stringify({
      workerId: 'mac-mini-1',
      repoUrl: 'https://evil.example.com/ataversebydinil/atax-cap-freelance-gig-bridge.git',
    }),
  });
  const nonGhRes = await handleLocalWorkerRequest(nonGhReq, env, fetcher);
  assert.equal(nonGhRes.status, 200);
  const nonGhData = await nonGhRes.json();
  assert.equal(nonGhData.authenticated, false);
  assert.equal(nonGhData.extraHeader, undefined);
});

test('11. Scoped public gateway ingress allows only declared webhook/callback subpaths without ATAX auth', async () => {
  const badRoot = validateEndpointDeclaration({ name: 'http', localPort: 5678, publicPathPrefixes: ['/'] });
  assert.equal(badRoot.valid, false);
  const badTrav = validateEndpointDeclaration({ name: 'http', localPort: 5678, publicPathPrefixes: ['/webhook/../admin'] });
  assert.equal(badTrav.valid, false);

  const good = validateEndpointDeclaration({
    name: 'http',
    localPort: 5678,
    publicPathPrefixes: ['/webhook/', '/rest/oauth2-credential/callback'],
  });
  assert.equal(good.valid, true);
  assert.deepEqual(good.endpoint.publicPathPrefixes, ['/webhook/', '/rest/oauth2-credential/callback']);

  assert.equal(isPublicGatewaySubpathAllowed('/webhook/whatsapp-cloud?hub.challenge=123', { metadata: { publicPathPrefixes: ['/webhook/'] } }), true);
  assert.equal(isPublicGatewaySubpathAllowed('/rest/oauth2-credential/callback?code=abc', { metadata: { publicPathPrefixes: ['/rest/oauth2-credential/callback'] } }), true);
  assert.equal(isPublicGatewaySubpathAllowed('/api/v1/workflows', { metadata: { publicPathPrefixes: ['/webhook/'] } }), false);
  assert.equal(isPublicGatewaySubpathAllowed('/webhook/%2e%2e/api/v1/workflows', { metadata: { publicPathPrefixes: ['/webhook/'] } }), false);

  const env = makeEnv();
  const workerStore = createLocalWorkerStore(env, fetch);
  const controlStore = createRemoteControlStore(env, fetch);
  await workerStore.registerWorker({ workerId: 'mac-mini-1', hostname: 'm1', platform: 'darwin', arch: 'x64' });
  await controlStore.updateDesiredConfig('mac-mini-1', {
    accessMode: 'trusted_machine',
    endpointExposurePolicy: { enabled: true, authMode: 'atax_authenticated', allowLocalhostOnly: true, requireHealthCheck: true },
  });
  const app = await controlStore.deployAppInstance({
    appId: 'n8n-orchestrator',
    workerId: 'mac-mini-1',
    repoUrl: 'https://github.com/n8n-io/n8n-nodes-starter.git',
    startCmd: 'n8n start',
    port: 5678,
    declaredEndpoints: [
      {
        name: 'http',
        localPort: 5678,
        basePath: '/',
        healthPath: '/healthz',
        publicPathPrefixes: ['/webhook/', '/rest/oauth2-credential/callback'],
      },
    ],
  });
  await controlStore.registerEndpoint('mac-mini-1', {
    instanceId: app.instance_id,
    name: 'http',
    localPort: 5678,
    basePath: '/',
    healthPath: '/healthz',
    verified: true,
    healthStatus: 'healthy',
  });

  const unsub = workerStore.subscribe((ev) => {
    if (ev.table === 'atax_remote_gateway_request') {
      controlStore.completeGatewayResponse(ev.record.workerId, ev.record.requestId, {
        status: 200,
        headers: { 'content-type': 'application/json' },
        bodyBase64: Buffer.from(JSON.stringify({ ok: true, path: ev.record.path })).toString('base64'),
      });
    }
  });

  try {
    const authenticate = async (req) => ({
      authenticated: req.headers.get('authorization') === 'Bearer owner-secret',
      principal: req.headers.get('authorization') === 'Bearer owner-secret' ? { id: 'owner-1', authMethod: 'shared' } : null,
    });

    const pubRes = await handleLocalWorkerRequest(
      new Request('https://atax.example/api/remote/gateway/n8n-orchestrator/webhook/whatsapp-cloud?hub.challenge=xyz', {
        method: 'GET',
      }),
      env,
      fetch,
      authenticate,
      null
    );
    assert.equal(pubRes.status, 200);
    assert.equal(pubRes.headers.get('x-atax-gateway-auth'), 'public_scoped');
    const pubBody = await pubRes.json();
    assert.equal(pubBody.path, '/webhook/whatsapp-cloud?hub.challenge=xyz');

    const privBlocked = await handleLocalWorkerRequest(
      new Request('https://atax.example/api/remote/gateway/n8n-orchestrator/api/v1/workflows', { method: 'GET' }),
      env,
      fetch,
      authenticate,
      null
    );
    assert.equal(privBlocked.status, 401);

    const privOk = await handleLocalWorkerRequest(
      new Request('https://atax.example/api/remote/gateway/n8n-orchestrator/api/v1/workflows', {
        method: 'GET',
        headers: { authorization: 'Bearer owner-secret' },
      }),
      env,
      fetch,
      authenticate,
      null
    );
    assert.equal(privOk.status, 200);
    assert.equal(privOk.headers.get('x-atax-gateway-auth'), 'authenticated');
  } finally {
    unsub();
  }
});

test('Scoped ATAX Vault credential brokering resolves owner-declared bindings and blocks cross-worker or forbidden access', async () => {
  const { validateAppDeploySpec, validateVaultBindings } = await import('../../shared/atax-remote-contracts.mjs');
  const { getProviderManifest } = await import('./provider-manifests.mjs');

  const metaManifest = getProviderManifest('meta');
  assert.ok(metaManifest, 'meta provider manifest should exist');
  assert.equal(metaManifest.provider_id, 'meta');
  assert.ok(metaManifest.ui.metadataFields.some((f) => f.key === 'whatsapp_phone_number_id'));
  assert.ok(metaManifest.ui.metadataFields.some((f) => f.key === 'instagram_business_account_id'));

  const badForbidden = validateVaultBindings([
    { provider: 'meta', tokenEnvVar: 'SUPABASE_SERVICE_ROLE_KEY' },
  ]);
  assert.equal(badForbidden.valid, false);

  const badDuplicate = validateVaultBindings([
    { provider: 'meta', tokenEnvVar: 'SHARED_VAR' },
    { provider: 'gmail', tokenEnvVar: 'SHARED_VAR' },
  ]);
  assert.equal(badDuplicate.valid, false);

  const goodSpec = validateAppDeploySpec({
    appId: 'n8n-vault-test',
    workerId: 'vault-worker-1',
    repoUrl: 'https://github.com/example/n8n-config.git',
    startCmd: 'node server.js',
    vaultBindings: [
      {
        provider: 'meta',
        tokenEnvVar: 'META_SYSTEM_USER_TOKEN',
        metadataEnvMap: {
          whatsapp_phone_number_id: 'WHATSAPP_PHONE_NUMBER_ID',
          whatsapp_verify_token: 'WHATSAPP_VERIFY_TOKEN',
          instagram_business_account_id: 'INSTAGRAM_BUSINESS_ACCOUNT_ID',
        },
      },
      {
        provider: 'gmail',
        alias: 'PERSONAL',
        tokenEnvVar: 'GMAIL_OAUTH_TOKEN',
        accountIdEnvVar: 'GMAIL_USER_EMAIL',
        metadataEnvMap: {
          client_id: 'GMAIL_CLIENT_ID',
          client_secret: 'GMAIL_CLIENT_SECRET',
        },
      },
    ],
  });
  assert.equal(goodSpec.valid, true, JSON.stringify(goodSpec.errors));
  assert.equal(goodSpec.spec.vaultBindings.length, 2);

  const workerToken = 'vault-broker-worker-token-12345';
  const env = {
    ATAX_LOCAL_WORKER_TOKEN: workerToken,
    MCP_UNIFIED_ACCOUNTS_JSON: JSON.stringify([
      {
        provider: 'meta',
        alias: 'PRIMARY',
        token: 'EAAG_SUPER_SECRET_META_TOKEN',
        accountId: '9988776655',
        metadata: {
          whatsapp_phone_number_id: '104928374651234',
          whatsapp_verify_token: 'wa-verify-xyz',
          instagram_business_account_id: '17841400123456789',
        },
        enabled: true,
      },
      {
        provider: 'gmail',
        alias: 'PERSONAL',
        token: '1//SUPER_SECRET_GMAIL_REFRESH',
        accountId: 'todadjp@gmail.com',
        metadata: {
          client_id: '12345.apps.googleusercontent.com',
          client_secret: 'GOCSPX-secret-val',
        },
        enabled: true,
      },
      {
        provider: 'github',
        alias: 'UNBOUND',
        token: 'ghp_MUST_NEVER_LEAK_TO_APP',
        enabled: true,
      },
    ]),
  };

  const controlStore = createRemoteControlStore(env);
  const app = await controlStore.deployAppInstance({
    appId: 'n8n-vault-test',
    workerId: 'vault-worker-1',
    repoUrl: 'https://github.com/example/n8n-config.git',
    startCmd: 'node server.js',
    vaultBindings: goodSpec.spec.vaultBindings,
  });
  assert.equal(app.vault_bindings.length, 2);
  assert.equal(app.env['$ataxVaultBindings'], undefined);

  const unauthRes = await handleLocalWorkerRequest(
    new Request('https://atax.test/api/remote/vault/broker', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ workerId: 'vault-worker-1', instanceId: app.instance_id }),
    }),
    env
  );
  assert.equal(unauthRes.status, 401);

  const crossWorkerRes = await handleLocalWorkerRequest(
    new Request('https://atax.test/api/remote/vault/broker', {
      method: 'POST',
      headers: {
        authorization: `Bearer ${workerToken}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({ workerId: 'other-worker-2', instanceId: app.instance_id }),
    }),
    env
  );
  assert.equal(crossWorkerRes.status, 403);

  const okRes = await handleLocalWorkerRequest(
    new Request('https://atax.test/api/remote/vault/broker', {
      method: 'POST',
      headers: {
        authorization: `Bearer ${workerToken}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({ workerId: 'vault-worker-1', instanceId: app.instance_id }),
    }),
    env
  );
  assert.equal(okRes.status, 200);
  assert.equal(okRes.headers.get('cache-control'), 'no-store');
  const body = await okRes.json();
  assert.equal(body.ok, true);
  assert.equal(body.env.META_SYSTEM_USER_TOKEN, 'EAAG_SUPER_SECRET_META_TOKEN');
  assert.equal(body.env.WHATSAPP_PHONE_NUMBER_ID, '104928374651234');
  assert.equal(body.env.WHATSAPP_VERIFY_TOKEN, 'wa-verify-xyz');
  assert.equal(body.env.INSTAGRAM_BUSINESS_ACCOUNT_ID, '17841400123456789');
  assert.equal(body.env.GMAIL_OAUTH_TOKEN, '1//SUPER_SECRET_GMAIL_REFRESH');
  assert.equal(body.env.GMAIL_USER_EMAIL, 'todadjp@gmail.com');
  assert.equal(body.env.GMAIL_CLIENT_ID, '12345.apps.googleusercontent.com');
  assert.equal(body.env.GMAIL_CLIENT_SECRET, 'GOCSPX-secret-val');
  assert.equal(JSON.stringify(body).includes('ghp_MUST_NEVER_LEAK_TO_APP'), false);

  const appMissingReq = await controlStore.deployAppInstance({
    appId: 'n8n-vault-req',
    workerId: 'vault-worker-1',
    repoUrl: 'https://github.com/example/n8n-config.git',
    startCmd: 'node server.js',
    vaultBindings: [
      { provider: 'openai', tokenEnvVar: 'AGENT_LLM_CREDENTIAL', required: true },
    ],
  });
  const missingRes = await handleLocalWorkerRequest(
    new Request('https://atax.test/api/remote/vault/broker', {
      method: 'POST',
      headers: {
        authorization: `Bearer ${workerToken}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({ workerId: 'vault-worker-1', instanceId: appMissingReq.instance_id }),
    }),
    env
  );
  assert.equal(missingRes.status, 424);
});

test('Application Gateway returns HTML sign-in page for unauthenticated browsers and JSON 401 for API callers', async () => {
  const { handleLocalWorkerRequest } = await import('./local-worker-routes.mjs');
  const env = {
    __isSettingsSessionAuthenticated: async () => false,
  };

  // Browser navigation (Accept: text/html) receives interactive sign-in HTML instead of raw JSON
  const htmlRes = await handleLocalWorkerRequest(
    new Request('https://atax.test/api/remote/gateway/n8n-orchestrator/', {
      method: 'GET',
      headers: { accept: 'text/html,application/xhtml+xml' },
    }),
    env
  );
  assert.equal(htmlRes.status, 401);
  assert.match(htmlRes.headers.get('content-type') || '', /text\/html/i);
  const htmlBody = await htmlRes.text();
  assert.match(htmlBody, /Unlock ATAX Gateway/);
  assert.match(htmlBody, /\/api\/settings\/auth\/unlock/);
  assert.match(htmlBody, /n8n-orchestrator/);

  // API / non-HTML caller still receives JSON 401
  const apiRes = await handleLocalWorkerRequest(
    new Request('https://atax.test/api/remote/gateway/n8n-orchestrator/', {
      method: 'GET',
      headers: { accept: 'application/json' },
    }),
    env
  );
  assert.equal(apiRes.status, 401);
  assert.match(apiRes.headers.get('content-type') || '', /application\/json/i);
  const apiJson = await apiRes.json();
  assert.equal(apiJson.error, 'Authenticated ATAX caller required for application gateway');

  // Authenticated browser visiting offline app receives friendly HTML 503
  const authedEnv = {
    __isSettingsSessionAuthenticated: async () => true,
  };
  const offlineHtmlRes = await handleLocalWorkerRequest(
    new Request('https://atax.test/api/remote/gateway/offline-demo/', {
      method: 'GET',
      headers: { accept: 'text/html' },
    }),
    authedEnv
  );
  assert.equal(offlineHtmlRes.status, 503);
  assert.match(offlineHtmlRes.headers.get('content-type') || '', /text\/html/i);
  const offlineBody = await offlineHtmlRes.text();
  assert.match(offlineBody, /offline-demo is offline/);
});

test('14. Unified 30-day two-way message board: MCP send, worker reply, SSE push, and 30-day rolling expiration', async () => {
  const env = {
    ATAX_LOCAL_WORKER_TOKEN: 'test-token-msg-board-123456',
    __localWorkerMemoryStore: { workers: new Map(), jobs: new Map() },
  };
  const sendTool = ataxRemoteTools.find((t) => t.name === 'atax_compute_remote_message_send');
  const listTool = ataxRemoteTools.find((t) => t.name === 'atax_compute_remote_messages_list');
  assert.ok(sendTool, 'atax_compute_remote_message_send should exist');
  assert.ok(listTool, 'atax_compute_remote_messages_list should exist');

  // Seed an expired message (31 days ago) directly in store to verify 30-day rolling pruning
  const { createRemoteControlStore } = await import('./remote-control-store.mjs');
  const control = createRemoteControlStore(env, fetch);
  const thirtyOneDaysAgo = Date.now() - 31 * 24 * 60 * 60 * 1000;
  await control.postMessage('pixel-9-worker', {
    senderType: 'mcp_agent',
    senderLabel: 'Old Agent',
    body: 'This message should expire after 30 days',
    nowMs: thirtyOneDaysAgo,
  });

  // MCP client pushes a fresh message to the device
  const sent = await sendTool.invoke(
    { workerId: 'pixel-9-worker', body: 'Hey, can you confirm the studio audio levels?', senderLabel: 'Gemini' },
    null,
    { id: 'owner-1', authMethod: 'shared', scopes: new Set(['atax:read', 'atax:write']) },
    { env, fetcher: fetch }
  );
  assert.equal(sent.ok, true);
  assert.equal(sent.retentionDays, 30);
  assert.equal(sent.message.senderType, 'mcp_agent');
  assert.equal(sent.message.senderLabel, 'Gemini');

  // Device reads its own messages over worker-authenticated /api/remote/messages
  const getRes = await handleLocalWorkerRequest(
    new Request('https://atax.local/api/remote/messages?workerId=pixel-9-worker', {
      method: 'GET',
      headers: { authorization: 'Bearer test-token-msg-board-123456' },
    }),
    env,
    fetch
  );
  assert.equal(getRes.status, 200);
  const getBody = await getRes.json();
  assert.equal(getBody.ok, true);
  assert.equal(getBody.retentionDays, 30);
  assert.equal(getBody.count, 1); // 31-day-old message was pruned!
  assert.equal(getBody.messages[0].body, 'Hey, can you confirm the studio audio levels?');

  // Device user replies back
  const postRes = await handleLocalWorkerRequest(
    new Request('https://atax.local/api/remote/messages', {
      method: 'POST',
      headers: {
        authorization: 'Bearer test-token-msg-board-123456',
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        workerId: 'pixel-9-worker',
        body: 'Levels look clean, peaking at -6 dB.',
        senderLabel: 'Pixel 9',
      }),
    }),
    env,
    fetch
  );
  assert.equal(postRes.status, 200);
  const postBody = await postRes.json();
  assert.equal(postBody.ok, true);
  assert.equal(postBody.message.senderType, 'device_user');

  // MCP client reads the full 2-way rolling thread
  const listed = await listTool.invoke(
    { workerId: 'pixel-9-worker' },
    null,
    { id: 'owner-1' },
    { env, fetcher: fetch }
  );
  assert.equal(listed.ok, true);
  assert.equal(listed.count, 2);
  assert.equal(listed.messages[0].senderType, 'mcp_agent');
  assert.equal(listed.messages[1].senderType, 'device_user');
  assert.equal(listed.messages[1].body, 'Levels look clean, peaking at -6 dB.');

  // Verify SQL migration defines atax_remote_messages with 30-day expiration & Realtime
  const msgMigrationSql = fs.readFileSync(
    path.resolve(process.cwd(), 'supabase/migrations/20261212120000_atax_remote_message_board.sql'),
    'utf8'
  );
  assert.ok(msgMigrationSql.includes('create table if not exists public.atax_remote_messages'));
  assert.ok(msgMigrationSql.includes("interval '30 days'"));
  assert.ok(msgMigrationSql.includes('alter publication supabase_realtime add table public.atax_remote_messages'));
});

test('15. Android APK install dispatch validates HTTPS URL and SHA-256 and emits SSE event', async () => {
  const env = {
    ATAX_LOCAL_WORKER_TOKEN: 'test-token-apk-install-123456',
    __localWorkerMemoryStore: { workers: new Map(), jobs: new Map() },
  };
  const installTool = ataxRemoteTools.find((t) => t.name === 'atax_compute_remote_android_app_install');
  assert.ok(installTool, 'atax_compute_remote_android_app_install should exist');

  // Rejects non-HTTPS URL
  await assert.rejects(
    () =>
      installTool.invoke(
        { workerId: 'pixel-9-worker', appName: 'ATAX Companion', apkUrl: 'http://example.com/app.apk' },
        null,
        { id: 'owner-1', authMethod: 'shared', scopes: new Set(['atax:write']) },
        { env, fetcher: fetch }
      ),
    /HTTPS/
  );

  // Rejects loopback/private URL
  await assert.rejects(
    () =>
      installTool.invoke(
        { workerId: 'pixel-9-worker', appName: 'ATAX Companion', apkUrl: 'https://127.0.0.1/app.apk' },
        null,
        { id: 'owner-1', authMethod: 'shared', scopes: new Set(['atax:write']) },
        { env, fetcher: fetch }
      ),
    /private|loopback/
  );

  // Dispatches valid HTTPS APK install with SHA-256
  const validSha = 'a'.repeat(64);
  const res = await installTool.invoke(
    {
      workerId: 'pixel-9-worker',
      appName: 'ATAX Studio Controller',
      apkUrl: 'https://github.com/dinilmusick/ATAX/releases/download/v1.0.0/studio.apk',
      packageName: 'com.atax.studio',
      versionName: '1.0.0',
      sha256: validSha,
    },
    null,
    { id: 'owner-1', authMethod: 'shared', scopes: new Set(['atax:write']) },
    { env, fetcher: fetch }
  );
  assert.equal(res.ok, true);
  assert.equal(res.command.appName, 'ATAX Studio Controller');
  assert.equal(res.command.sha256, validSha);
  assert.equal(res.command.workerId, 'pixel-9-worker');
});

test('16. Linux desktop parity: trusted_machine native app discovery, .desktop launch, and allowAnyInstalled', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'atax-linux-native-'));
  const desktopDir = path.join(tmpDir, '.local', 'share', 'applications');
  fs.mkdirSync(desktopDir, { recursive: true });
  const desktopFile = path.join(desktopDir, 'code.desktop');
  fs.writeFileSync(
    desktopFile,
    '[Desktop Entry]\nType=Application\nName=Visual Studio Code\nExec=/usr/bin/code %F\n',
    'utf8'
  );

  const discovered = listInstalledLinuxApps({ platform: 'linux', homeDir: tmpDir });
  assert.ok(discovered.some((a) => a.appId === 'code' && a.name === 'Visual Studio Code'));

  const validated = validateDesiredRemoteConfig({
    workerId: 'todadjp-hunter-linux-x64',
    revision: 1,
    accessMode: 'trusted_machine',
    workspaceRoots: ['/home/todadjp/atax-workspaces'],
    additionalAuthorizedDirs: ['/home/todadjp'],
    nativeAppPolicy: {
      enabled: true,
      allowAnyInstalled: true,
      allowlist: [{ appId: 'code', name: 'Visual Studio Code', path: desktopFile }],
    },
  });
  assert.equal(validated.valid, true);

  const { effectiveConfig } = evaluateEffectiveConfiguration(
    validated.config,
    { allowTrustedMachine: true, allowNativeApps: true, allowAppHosting: true, allowEndpointExposure: true },
    { platform: 'linux', arch: 'x64', hasGuiSession: true, fullDiskAccess: 'not_applicable' }
  );
  assert.equal(effectiveConfig.accessMode, 'trusted_machine');
  assert.equal(effectiveConfig.nativeAppPolicy.enabled, true);
  assert.equal(effectiveConfig.nativeAppPolicy.allowAnyInstalled, true);

  const spawned = [];
  const res = await launchNativeMacApp(
    { appId: 'code', args: ['/home/todadjp/project'] },
    {
      effectiveConfig,
      machineCapabilities: { hasGuiSession: true },
      platform: 'linux',
      homeDir: tmpDir,
      spawnFn: (cmd, args) => {
        spawned.push({ cmd, args });
        return { unref() {} };
      },
    }
  );
  assert.equal(res.ok, true);
  assert.equal(res.platform, 'linux');
  assert.equal(res.status, 'launched');
  assert.equal(spawned[0].cmd, 'gio');
  assert.equal(spawned[0].args[0], 'launch');
  assert.equal(spawned[0].args[1], desktopFile);
});
