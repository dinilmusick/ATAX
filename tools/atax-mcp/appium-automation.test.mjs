/**
 * Comprehensive Mocked Test Suite for Unified Cross-Platform Appium Automation.
 *
 * Test Classification: MOCKED (local loopback W3C WebDriver HTTP server + injected
 * process/filesystem/execFile doubles). Does NOT claim physical-device or simulator execution.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';

import {
  APPIUM_PROVISIONING_MANIFEST,
  AUTOMATION_DRIVERS,
  AUTOMATION_PLATFORMS,
  AutomationError,
  PERMISSION_STATES,
  getCompatibleTargetsForHost,
  isTargetCompatibleWithHost,
  normalizeHostPlatform,
  validateAppiumEndpointUrl,
  validateNavigationUrl,
} from '../../shared/appium-automation/appium-automation-contracts.mjs';
import { AppiumAutomationEngine } from '../../shared/appium-automation/appium-automation-engine.mjs';
import { AppiumServerLifecycle, redactAppiumLog } from '../../shared/appium-automation/appium-server-lifecycle.mjs';
import { AppiumSessionManager } from '../../shared/appium-automation/appium-session-manager.mjs';
import { createDriverAdapter } from '../../shared/appium-automation/driver-adapters.mjs';
import {
  buildProvisioningPlan,
  checkDriverCompatibility,
  discoverHostAppiumEnvironment,
  executeProvisioningPlan,
} from '../../shared/appium-automation/driver-provisioning.mjs';
import {
  LEGACY_ANDROID_MIGRATION_POLICY,
  translateLegacyAndroidCommand,
} from '../../shared/appium-automation/legacy-android-adapter.mjs';
import { createPlatformPermissionChecker } from '../../shared/appium-automation/permission-checker.mjs';
import { createTargetAwareAppDiscoverer, discoverTargets } from '../../shared/appium-automation/target-discovery.mjs';

function startMockAppiumServer({ viewport = { width: 1440, height: 900 } } = {}) {
  let seq = 0;
  let currentViewport = { ...viewport };
  let statusOverride = null;
  let waitPollCount = 0;
  const sessions = new Map();
  const deletedSessions = [];
  const requests = [];

  const server = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const rawBody = Buffer.concat(chunks).toString('utf8');
    const body = rawBody ? JSON.parse(rawBody) : null;
    requests.push({ method: req.method, url: req.url, body });

    res.setHeader('content-type', 'application/json');
    const send = (status, value) => {
      res.writeHead(status);
      res.end(JSON.stringify({ value }));
    };

    if (req.method === 'GET' && req.url === '/status') {
      if (statusOverride) return send(statusOverride.status ?? 200, statusOverride.value);
      return send(200, { ready: true, build: { version: '3.9.1-mock' } });
    }

    if (req.method === 'POST' && req.url === '/session') {
      const caps = body?.capabilities?.alwaysMatch || {};
      if (caps['appium:bundleId'] === 'com.denied.permission') {
        return send(500, {
          error: 'unknown error',
          message: 'Accessibility permission not granted for Xcode Helper.app',
        });
      }
      const sid = `wd_${++seq}`;
      sessions.set(sid, {
        caps,
        text: '',
        url: null,
        lastApp: caps['appium:appPackage'] || caps['appium:bundleId'] || caps['appium:app'] || null,
      });
      return send(200, { sessionId: sid, capabilities: caps });
    }

    const m = req.url.match(/^\/session\/([^/]+)(.*)$/);
    if (!m) return send(404, { error: 'unknown command', message: `Unhandled ${req.method} ${req.url}` });
    const [, sid, rest] = m;
    const sess = sessions.get(sid);
    if (!sess) return send(404, { error: 'invalid session id', message: 'Invalid session id' });

    if (req.method === 'DELETE' && rest === '') {
      sessions.delete(sid);
      deletedSessions.push(sid);
      return send(200, null);
    }
    if (req.method === 'GET' && rest === '/window/rect') {
      return send(200, { x: 0, y: 0, width: currentViewport.width, height: currentViewport.height });
    }
    if (req.method === 'POST' && rest === '/execute/sync') {
      if (body?.script?.includes('launch') || body?.script?.includes('activate')) {
        sess.lastApp = body.args?.[0]?.appId || body.args?.[0]?.bundleId || body.args?.[0]?.app;
      }
      if (body?.script?.includes('terminate')) {
        sess.lastApp = null;
      }
      return send(200, null);
    }
    if (req.method === 'POST' && rest === '/url') {
      sess.url = body?.url;
      return send(200, null);
    }
    if (req.method === 'GET' && rest === '/source') {
      return send(200, `<App name="${sess.lastApp || 'Desktop'}"><Button id="new_note" text="New Note"/><TextField id="editor" text="${sess.text}"/></App>`);
    }
    if (req.method === 'POST' && rest === '/element') {
      const val = String(body?.value || '');
      if (val.includes('fatal_server_err')) {
        return send(500, { error: 'unknown error', message: 'Internal Appium WebDriverAgent crash' });
      }
      if (val.includes('eventually_appears')) {
        waitPollCount += 1;
        if (waitPollCount < 2) {
          return send(404, { error: 'no such element', message: 'No such element found yet' });
        }
        return send(200, { 'element-6066-11e4-a52e-4f735466cecf': 'el_appeared' });
      }
      if (val.includes('missing')) {
        return send(404, { error: 'no such element', message: 'No such element found' });
      }
      return send(200, { 'element-6066-11e4-a52e-4f735466cecf': `el_${val || '1'}` });
    }
    if (req.method === 'POST' && rest === '/elements') {
      return send(200, [{ 'element-6066-11e4-a52e-4f735466cecf': 'el_1' }, { 'element-6066-11e4-a52e-4f735466cecf': 'el_2' }]);
    }
    if (req.method === 'POST' && rest.endsWith('/click')) return send(200, null);
    if (req.method === 'POST' && rest.endsWith('/clear')) {
      sess.text = '';
      return send(200, null);
    }
    if (req.method === 'POST' && rest.endsWith('/value')) {
      sess.text = body?.text || '';
      return send(200, null);
    }
    if (req.method === 'POST' && rest === '/actions') return send(200, null);
    if (req.method === 'GET' && rest === '/screenshot') return send(200, Buffer.from('mock-png-bytes').toString('base64'));
    if (req.method === 'GET' && rest === '/alert/text') return send(200, 'Allow notifications?');
    if (req.method === 'GET' && rest.endsWith('/text')) return send(200, sess.text || 'New Note');
    if (req.method === 'GET' && rest.includes('/attribute/')) {
      const attr = decodeURIComponent(rest.split('/attribute/')[1]);
      if (attr === 'unsupported_attr') {
        return send(400, { error: 'unsupported operation', message: 'Attribute "unsupported_attr" is not supported on this platform' });
      }
      if (attr === 'crash_attr') {
        return send(500, { error: 'unknown error', message: 'Lost connection to WebDriverAgent process' });
      }
      return send(200, attr === 'enabled' ? 'true' : sess.text || 'mock');
    }
    if (req.method === 'POST' && (rest === '/alert/accept' || rest === '/alert/dismiss')) return send(200, null);
    return send(404, { error: 'unknown command', message: `Unhandled ${req.method} ${rest}` });
  });

  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      resolve({
        endpointUrl: `http://127.0.0.1:${port}`,
        requests,
        sessions,
        deletedSessions,
        setViewport(vp) { currentViewport = { ...vp }; },
        setStatusOverride(ov) { statusOverride = ov; },
        resetWaitPollCount() { waitPollCount = 0; },
        close: () => new Promise((r) => server.close(r)),
      });
    });
  });
}

// 1. Host-vs-Target Architecture & Driver Matrix
test('host-vs-target matrix decouples host OS from target OS and pins API 21 compatible UiAutomator2', () => {
  assert.deepEqual(AUTOMATION_PLATFORMS, ['android', 'ios', 'macos', 'linux']);
  assert.equal(normalizeHostPlatform('darwin'), 'macos');
  assert.deepEqual([...getCompatibleTargetsForHost('darwin')], ['macos', 'android', 'ios']);
  assert.deepEqual([...getCompatibleTargetsForHost('linux')], ['linux', 'android']);
  assert.equal(isTargetCompatibleWithHost('macos', 'ios'), true);
  assert.equal(isTargetCompatibleWithHost('linux', 'ios'), false);
  assert.equal(isTargetCompatibleWithHost('linux', 'macos'), false);
  assert.equal(isTargetCompatibleWithHost('linux', 'android'), true);

  // Version-pinned manifest verification (including Android 5.0.2 / API 21)
  assert.equal(APPIUM_PROVISIONING_MANIFEST.appium.version, '3.9.1');
  assert.equal(APPIUM_PROVISIONING_MANIFEST.drivers.uiautomator2.version, '5.0.0');
  assert.equal(APPIUM_PROVISIONING_MANIFEST.drivers.uiautomator2.minAndroidApi, 21);

  const api21Compat = checkDriverCompatibility('uiautomator2', '5.0.0', '3.9.1');
  assert.equal(api21Compat.compatible, true);
  assert.equal(api21Compat.api21Compatible, true);
  assert.equal(api21Compat.minAndroidApi, 21);

  const api26Only = checkDriverCompatibility('uiautomator2', '6.7.13', '3.9.1');
  assert.equal(api26Only.compatible, true);
  assert.equal(api26Only.api21Compatible, false);
  assert.equal(api26Only.minAndroidApi, 26);

  const appium4Only = checkDriverCompatibility('mac2', '5.3.2', '3.9.1');
  assert.equal(appium4Only.compatible, false);
});

// 2. Multi-Driver Provisioning Inventory & Plan Generation
test('multi-driver discovery inventories all drivers usable on a host (macOS: mac2+uiautomator2+xcuitest)', async () => {
  const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), 'atax-appium-home-'));
  try {
    const appiumBin = path.join(tmpHome, '.atax', 'automation', 'appium3', 'node_modules', '.bin', 'appium');
    const appiumPkg = path.join(tmpHome, '.atax', 'automation', 'appium3', 'node_modules', 'appium', 'package.json');
    const appiumHome = path.join(tmpHome, '.atax', 'automation', 'appium-home');
    const mac2Pkg = path.join(appiumHome, 'node_modules', 'appium-mac2-driver', 'package.json');
    const uia2Pkg = path.join(appiumHome, 'node_modules', 'appium-uiautomator2-driver', 'package.json');

    fs.mkdirSync(path.dirname(appiumBin), { recursive: true });
    fs.writeFileSync(appiumBin, '#!/bin/sh\n', 'utf8');
    fs.mkdirSync(path.dirname(appiumPkg), { recursive: true });
    fs.writeFileSync(appiumPkg, JSON.stringify({ name: 'appium', version: '3.9.1' }), 'utf8');
    fs.mkdirSync(path.dirname(mac2Pkg), { recursive: true });
    fs.writeFileSync(mac2Pkg, JSON.stringify({ name: 'appium-mac2-driver', version: '4.5.1' }), 'utf8');
    fs.mkdirSync(path.dirname(uia2Pkg), { recursive: true });
    fs.writeFileSync(uia2Pkg, JSON.stringify({ name: 'appium-uiautomator2-driver', version: '5.0.0' }), 'utf8');

    const androidSdk = path.join(tmpHome, 'android-sdk');
    fs.mkdirSync(androidSdk, { recursive: true });

    const fakeExec = async (bin, args) => {
      if (bin === 'xcode-select') return { stdout: '/Applications/Xcode.app/Contents/Developer\n', stderr: '' };
      if (bin === 'adb') return { stdout: 'Android Debug Bridge version 1.0.41\n', stderr: '' };
      if (bin === 'java') return { stdout: '', stderr: 'openjdk version "17.0.10"\n' };
      if (bin === 'xcrun') return { stdout: 'usage: simctl\n', stderr: '' };
      throw new Error(`unexpected ${bin} ${args.join(' ')}`);
    };

    const envInfo = await discoverHostAppiumEnvironment({
      hostPlatform: 'darwin',
      homeDir: tmpHome,
      env: { ANDROID_HOME: androidSdk },
      execFileFn: fakeExec,
    });

    assert.equal(envInfo.hostPlatform, 'macos');
    assert.deepEqual(envInfo.compatibleTargets, ['macos', 'android', 'ios']);
    assert.equal(envInfo.drivers.macos.installed, true);
    assert.equal(envInfo.drivers.macos.ready, true);
    assert.equal(envInfo.drivers.android.installed, true);
    assert.equal(envInfo.drivers.android.api21Compatible, true);
    assert.equal(envInfo.drivers.android.ready, true);
    // xcuitest was NOT installed — must report installed: false, ready: false!
    assert.equal(envInfo.drivers.ios.installed, false);
    assert.equal(envInfo.drivers.ios.ready, false);
    assert.deepEqual(envInfo.readyTargets, ['macos', 'android']);

    // Provisioning plan generation & dry-run execution
    const plan = buildProvisioningPlan({ hostPlatform: 'darwin', homeDir: tmpHome });
    assert.equal(plan.drivers.length, 3);
    assert.ok(plan.steps.some((s) => s.args.includes('appium-uiautomator2-driver@5.0.0')));
    const dryRun = await executeProvisioningPlan(plan, { dryRun: true });
    assert.equal(dryRun.ok, true);
    assert.equal(dryRun.results.length, plan.steps.length);

    // Linux host rejects iOS provisioning
    assert.throws(() => buildProvisioningPlan({ hostPlatform: 'linux', targets: ['ios'] }), AutomationError);
  } finally {
    fs.rmSync(tmpHome, { recursive: true, force: true });
  }
});

// 3. Permission Reporting (No False `default_unprobed` Granted!)
test('permission reporting never fakes granted:true without evidence and distinguishes all 5 states', async () => {
  assert.deepEqual([...PERMISSION_STATES], ['granted', 'denied', 'unverified', 'unavailable', 'user_action_required']);

  const mock = await startMockAppiumServer();
  try {
    // Engine with NO permissionChecker MUST report state: 'unverified', granted: false
    const unprobedEngine = new AppiumAutomationEngine({ endpointUrl: mock.endpointUrl });
    const unprobed = await unprobedEngine.execute({ ownerId: 'wf_1', platform: 'macos', operation: 'permission_status' });
    assert.equal(unprobed.state, 'unverified');
    assert.equal(unprobed.granted, false);
    assert.equal(unprobed.source, 'no_permission_checker');

    // macOS TCC denied -> user_action_required
    const macDeniedChecker = createPlatformPermissionChecker({
      hostPlatform: 'darwin',
      execFileFn: async (bin) => {
        if (bin === 'osascript') {
          const e = new Error('System Events got an error: osascript is not allowed assistive access. (-1719)');
          throw e;
        }
        return { stdout: 'GRANTED\n', stderr: '' };
      },
    });
    const macDenied = await macDeniedChecker('macos');
    assert.equal(macDenied.state, 'user_action_required');
    assert.equal(macDenied.granted, false);

    // Linux headless (no DISPLAY) -> unavailable
    const linuxHeadlessChecker = createPlatformPermissionChecker({
      hostPlatform: 'linux',
      env: {},
      execFileFn: async () => ({ stdout: '', stderr: '' }),
    });
    const linuxHeadless = await linuxHeadlessChecker('linux');
    assert.equal(linuxHeadless.state, 'unavailable');
    assert.equal(linuxHeadless.granted, false);

    // Linux desktop with DBus + AT-SPI2 -> granted
    const linuxOkChecker = createPlatformPermissionChecker({
      hostPlatform: 'linux',
      env: { DISPLAY: ':0', DBUS_SESSION_BUS_ADDRESS: 'unix:path=/run/user/1000/bus' },
      execFileFn: async (bin) => {
        if (bin === 'dbus-send') return { stdout: 'string "unix:path=/run/user/1000/at-spi/bus_0"\n', stderr: '' };
        throw new Error('unexpected');
      },
    });
    const linuxOk = await linuxOkChecker('linux');
    assert.equal(linuxOk.state, 'granted');
    assert.equal(linuxOk.granted, true);

    // Android ADB unauthorized -> user_action_required; authorized Moto G API 21 -> granted
    const adbUnauth = createPlatformPermissionChecker({
      hostPlatform: 'linux',
      execFileFn: async () => ({ stdout: 'List of devices attached\nTA93300ABC\tunauthorized usb:1-1\n', stderr: '' }),
    });
    const unauthRes = await adbUnauth('android');
    assert.equal(unauthRes.state, 'user_action_required');
    assert.equal(unauthRes.granted, false);

    const adbMotoG = createPlatformPermissionChecker({
      hostPlatform: 'linux',
      execFileFn: async (bin, args) => {
        if (args[0] === 'devices') return { stdout: 'List of devices attached\nTA93300ABC\tdevice model:Moto_G\n', stderr: '' };
        return { stdout: '21\n', stderr: '' };
      },
    });
    const motoRes = await adbMotoG('android');
    assert.equal(motoRes.state, 'granted');
    assert.equal(motoRes.granted, true);
    assert.equal(motoRes.device.apiLevel, 21);

    // iOS on Linux host -> unavailable
    const iosOnLinux = await linuxOkChecker('ios');
    assert.equal(iosOnLinux.state, 'unavailable');
    assert.equal(iosOnLinux.granted, false);
  } finally {
    await mock.close();
  }
});

// 4. Appium Session Lifecycle Regression Tests (No Leaked Sessions, Reaper, Shutdown, Idempotency)
test('session manager never leaks expired sessions, runs periodic reaper, cleans all on shutdown, and rejects stale idempotency', async () => {
  const terminatedRemoteIds = [];
  const mgr = new AppiumSessionManager({
    idleTimeoutMs: 50,
    maxSessionTtlMs: 200,
    onTerminate: async (rec) => {
      terminatedRemoteIds.push(rec.appiumSessionId);
    },
  });

  const s1 = mgr.register({ ownerId: 'wf_a', platform: 'macos', appiumSessionId: 'wd_1', appId: 'com.apple.Notes' });
  mgr.storeIdempotent('wf_a', 'create-notes-1', { ok: true, operation: 'create_session', session: s1 });

  // Force s1 expiration, then trigger synchronous sweep via findReusable/listSessions
  mgr.sessions.get(s1.sessionId).idleExpiresAt = Date.now() - 10;
  assert.equal(mgr.findReusable({ ownerId: 'wf_a', platform: 'macos', appId: 'com.apple.Notes' }), null);
  assert.equal(mgr.listSessions('wf_a').length, 0);
  // CRITICAL: Record must STILL be queued in pendingTermination so remote cleanup is NOT skipped!
  assert.equal(mgr.getPendingTerminationCount(), 1);
  // Stale idempotency key for expired session must NOT replay invalid sessionId
  assert.equal(mgr.getIdempotent('wf_a', 'create-notes-1'), null);
  // Accessing expired session throws SESSION_EXPIRED
  assert.throws(() => mgr.getOwned(s1.sessionId, 'wf_a'), (e) => e instanceof AutomationError && e.code === 'SESSION_EXPIRED');

  // Async reapExpired drains pendingTermination and calls onTerminate remotely
  const reaped = await mgr.reapExpired();
  assert.equal(reaped, 1);
  assert.deepEqual(terminatedRemoteIds, ['wd_1']);
  assert.equal(mgr.getPendingTerminationCount(), 0);

  // Concurrency-safe expiration: session expiring while locked finishes operation, then terminates remotely
  const s2 = mgr.register({ ownerId: 'wf_a', platform: 'android', appiumSessionId: 'wd_2', appId: 'com.example.app' });
  await mgr.withSessionLock(s2.sessionId, async () => {
    mgr.sessions.get(s2.sessionId).idleExpiresAt = Date.now() - 10;
    // Sweep during lock must NOT delete while locked
    mgr.reapExpiredSync();
    assert.ok(mgr.sessions.has(s2.sessionId));
  });
  // After lock releases, remote termination triggers
  await new Promise((r) => setTimeout(r, 20));
  assert.ok(terminatedRemoteIds.includes('wd_2'));

  // Periodic reaper automatically cleans expired sessions
  const s3 = mgr.register({ ownerId: 'wf_b', platform: 'linux', appiumSessionId: 'wd_3', appId: 'gedit' });
  mgr.sessions.get(s3.sessionId).idleExpiresAt = Date.now() - 10;
  mgr.startReaper(50);
  await new Promise((r) => setTimeout(r, 120));
  assert.ok(terminatedRemoteIds.includes('wd_3'));

  // shutdown() terminates all active owned sessions
  mgr.register({ ownerId: 'wf_c', platform: 'ios', appiumSessionId: 'wd_4', appId: 'com.apple.mobilenotes' });
  mgr.register({ ownerId: 'wf_c', platform: 'macos', appiumSessionId: 'wd_5', appId: 'com.apple.Safari' });
  const shut = await mgr.shutdown('test_shutdown');
  assert.equal(shut.terminatedCount, 2);
  assert.ok(terminatedRemoteIds.includes('wd_4'));
  assert.ok(terminatedRemoteIds.includes('wd_5'));
  assert.equal(mgr.listSessions().length, 0);
});

// 5. Appium Server Lifecycle Hardening Tests
test('server lifecycle handles spawn error without crashing, validates /status strictly, checks driver readiness, and redacts logs', async () => {
  // Log redaction
  const redacted = redactAppiumLog('Authorization: Bearer secret_token_12345 atw_mysecret123 password="my-password"');
  assert.ok(!redacted.includes('secret_token_12345'));
  assert.ok(!redacted.includes('atw_mysecret123'));
  assert.ok(!redacted.includes('my-password'));

  // Missing executable triggers child-process 'error' event -> structured AutomationError (no uncaught exception)
  const lifecycleMissing = new AppiumServerLifecycle({
    host: '127.0.0.1',
    port: 49999,
    fetchFn: async () => { throw new Error('ECONNREFUSED'); },
    spawnFn: () => {
      const fakeProc = new EventEmitter();
      fakeProc.stdout = new EventEmitter();
      fakeProc.stderr = new EventEmitter();
      fakeProc.exitCode = null;
      fakeProc.kill = () => {};
      setTimeout(() => {
        const err = new Error('spawn nonexistent-appium ENOENT');
        err.code = 'ENOENT';
        fakeProc.emit('error', err);
      }, 15);
      return fakeProc;
    },
  });
  await assert.rejects(
    () => lifecycleMissing.start({ appiumBin: 'nonexistent-appium', startupTimeoutMs: 500, pollIntervalMs: 25 }),
    (err) => err instanceof AutomationError && err.code === 'SERVER_UNAVAILABLE' && err.details.errno === 'ENOENT'
  );

  // Strict /status validation: ready: false or missing ready MUST NOT be treated as healthy
  const mock = await startMockAppiumServer();
  try {
    const lc = new AppiumServerLifecycle({ endpointUrl: mock.endpointUrl });
    mock.setStatusOverride({ status: 200, value: { ready: false, message: 'initializing' } });
    const hFalse = await lc.checkHealth(1000);
    assert.equal(hFalse.healthy, false);

    mock.setStatusOverride({ status: 200, value: {} });
    const hMissing = await lc.checkHealth(1000);
    assert.equal(hMissing.healthy, false);

    mock.setStatusOverride(null);
    const hTrue = await lc.checkHealth(1000);
    assert.equal(hTrue.healthy, true);

    // Driver readiness check fails when driver is NOT installed even if /status is healthy
    const notInstalled = await lc.checkDriverReadiness('ios', {
      driverInventory: {
        hostPlatform: 'macos',
        appium: { version: '3.9.1' },
        drivers: { ios: { installed: false, compatible: false, driverKey: 'xcuitest', appiumHome: '/tmp/home' } },
      },
    });
    assert.equal(notInstalled.ready, false);
    assert.equal(notInstalled.serverHealthy, true);
    assert.equal(notInstalled.code, 'DRIVER_NOT_INSTALLED');
  } finally {
    await mock.close();
  }
});

// 6. Target-Specific App & Device Discovery
test('target-aware app discovery never returns Mac apps for Android or iOS targets and handles API 21 pm fallback', async () => {
  const macNativeApps = () => ({ apps: [{ name: 'Notes', bundleId: 'com.apple.Notes' }] });
  const fakeExec = async (bin, args) => {
    if (bin === 'adb' && args[0] === 'devices') {
      return { stdout: 'List of devices attached\nMOTO_G_21\tdevice model:Moto_G\n', stderr: '' };
    }
    if (bin === 'adb' && args.includes('ro.build.version.release')) return { stdout: '5.0.2\n', stderr: '' };
    if (bin === 'adb' && args.includes('ro.build.version.sdk')) return { stdout: '21\n', stderr: '' };
    if (bin === 'adb' && args.includes('cmd')) {
      throw new Error('/system/bin/sh: cmd: not found'); // API 21 has no `cmd package`
    }
    if (bin === 'adb' && args.includes('pm')) {
      return { stdout: 'package:com.android.chrome\npackage:com.google.android.keep\n', stderr: '' };
    }
    if (bin === 'xcrun' && args[0] === 'simctl' && args[1] === 'list') {
      return {
        stdout: JSON.stringify({
          devices: { 'com.apple.CoreSimulator.SimRuntime.iOS-18-0': [{ udid: 'SIM-1234', name: 'iPhone 16', state: 'Booted', isAvailable: true }] },
        }),
        stderr: '',
      };
    }
    if (bin === 'xcrun' && args[0] === 'simctl' && args[1] === 'listapps') {
      return { stdout: '{ CFBundleIdentifier = "com.apple.mobilenotes"; CFBundleIdentifier = "com.apple.mobilesafari"; }', stderr: '' };
    }
    throw new Error(`unexpected ${bin} ${args.join(' ')}`);
  };

  const discoverer = createTargetAwareAppDiscoverer({
    hostPlatform: 'darwin',
    nativeAppInventoryProvider: macNativeApps,
    execFileFn: fakeExec,
  });

  // macOS target returns Mac apps
  const macApps = await discoverer('macos', { query: 'notes' });
  assert.equal(macApps.length, 1);
  assert.equal(macApps[0].appId, 'com.apple.Notes');

  // Android target returns ADB packages on Moto G (API 21) — NOT Mac Notes!
  const androidRes = await discoverer('android', {});
  assert.equal(androidRes.device.deviceId, 'MOTO_G_21');
  assert.equal(androidRes.device.apiLevel, 21);
  assert.ok(androidRes.apps.some((a) => a.appId === 'com.android.chrome' && a.deviceId === 'MOTO_G_21'));
  assert.ok(!androidRes.apps.some((a) => a.appId === 'com.apple.Notes'));

  // iOS target returns iOS simulator apps — NOT Mac Notes!
  const iosRes = await discoverer('ios', {});
  assert.equal(iosRes.device.deviceId, 'SIM-1234');
  assert.ok(iosRes.apps.some((a) => a.appId === 'com.apple.mobilenotes'));
  assert.ok(!iosRes.apps.some((a) => a.appId === 'com.apple.Notes'));

  // Disconnected Android device throws explicit DEVICE_NOT_FOUND
  const emptyAdbDiscoverer = createTargetAwareAppDiscoverer({
    hostPlatform: 'linux',
    execFileFn: async () => ({ stdout: 'List of devices attached\n\n', stderr: '' }),
  });
  await assert.rejects(
    () => emptyAdbDiscoverer('android', {}),
    (err) => err instanceof AutomationError && err.code === 'DEVICE_NOT_FOUND'
  );

  // discoverTargets works for Android
  const targets = await discoverTargets({ hostPlatform: 'darwin', targetPlatform: 'android', execFileFn: fakeExec });
  assert.equal(targets.length, 1);
  assert.equal(targets[0].deviceId, 'MOTO_G_21');
  assert.equal(targets[0].apiLevel, 21);
});

// 7. Viewport-Aware Gestures, Targeted wait_for Retries, and Structured read_properties Errors
test('scroll/swipe scale to actual viewport dimensions, wait_for propagates server errors, and read_properties distinguishes unsupported attrs vs server failures', async () => {
  const mock = await startMockAppiumServer({ viewport: { width: 720, height: 1280 } });
  try {
    const engine = new AppiumAutomationEngine({ endpointUrl: mock.endpointUrl });
    const created = await engine.execute({ ownerId: 'wf_geo', platform: 'android', operation: 'create_session', args: { appId: 'com.example.notes' } });
    const sessionId = created.session.sessionId;

    // Portrait Moto G 720x1280 swipe
    const swipe1 = await engine.execute({
      ownerId: 'wf_geo',
      sessionId,
      operation: 'swipe',
      args: { startX: 0.5, startY: 0.8, endX: 0.5, endY: 0.2 },
    });
    assert.deepEqual(swipe1.viewport, { width: 720, height: 1280, source: 'window_rect' });
    assert.equal(swipe1.start.x, 360);
    assert.equal(swipe1.start.y, 1024);
    assert.equal(swipe1.end.y, 256);

    // Wide desktop 2560x1440 scroll
    mock.setViewport({ width: 2560, height: 1440 });
    const scroll2 = await engine.execute({
      ownerId: 'wf_geo',
      sessionId,
      operation: 'scroll',
      args: { direction: 'down', distance: 0.5 },
    });
    assert.equal(scroll2.viewport.width, 2560);
    assert.equal(scroll2.viewport.height, 1440);
    assert.equal(scroll2.start.x, 1280);

    // wait_for retries ELEMENT_NOT_FOUND until element appears
    mock.resetWaitPollCount();
    const waited = await engine.execute({
      ownerId: 'wf_geo',
      sessionId,
      operation: 'wait_for',
      args: { selector: { strategy: 'id', value: 'eventually_appears' }, waitTimeoutMs: 2000, pollIntervalMs: 50 },
    });
    assert.equal(waited.found, true);
    assert.equal(waited.elementId, 'el_appeared');

    // wait_for MUST NOT swallow genuine DRIVER_ERROR into TIMEOUT
    await assert.rejects(
      () => engine.execute({
        ownerId: 'wf_geo',
        sessionId,
        operation: 'wait_for',
        args: { selector: { strategy: 'id', value: 'fatal_server_err' }, waitTimeoutMs: 2000, pollIntervalMs: 50 },
      }),
      (err) => err instanceof AutomationError && err.code === 'DRIVER_ERROR'
    );

    // read_properties marks unsupported attribute as null + lists it in unsupportedAttributes
    const propsOk = await engine.execute({
      ownerId: 'wf_geo',
      sessionId,
      operation: 'read_properties',
      args: { selector: { strategy: 'id', value: 'editor' }, attributes: ['text', 'enabled', 'unsupported_attr'] },
    });
    assert.equal(propsOk.properties.enabled, 'true');
    assert.equal(propsOk.properties.unsupported_attr, null);
    assert.deepEqual(propsOk.unsupportedAttributes, ['unsupported_attr']);

    // read_properties MUST propagate genuine server/driver failure instead of hiding it as null
    await assert.rejects(
      () => engine.execute({
        ownerId: 'wf_geo',
        sessionId,
        operation: 'read_properties',
        args: { selector: { strategy: 'id', value: 'editor' }, attributes: ['text', 'crash_attr'] },
      }),
      (err) => err instanceof AutomationError && err.code === 'DRIVER_ERROR'
    );

    await engine.shutdown();
    assert.ok(mock.deletedSessions.length >= 1);
  } finally {
    await mock.close();
  }
});

// 8. Generic Multi-App Workflow (Notes + Browser) Across All 4 Platforms + Security Invariants
test('security invariants and generic multi-app workflow (Notes + Browser) pass across all 4 platforms (mocked)', async () => {
  assert.equal(validateAppiumEndpointUrl('http://127.0.0.1:4723'), 'http://127.0.0.1:4723');
  assert.throws(() => validateAppiumEndpointUrl('http://0.0.0.0:4723'), AutomationError);
  assert.throws(() => new AppiumServerLifecycle({ host: '0.0.0.0', port: 4723 }), AutomationError);
  assert.equal(validateNavigationUrl('https://example.com/notes'), 'https://example.com/notes');
  for (const bad of ['javascript:alert(1)', 'file:///etc/passwd', 'http://insecure.example.com', 'intent://scan']) {
    assert.throws(() => validateNavigationUrl(bad), AutomationError);
  }

  const mock = await startMockAppiumServer();
  try {
    const engine = new AppiumAutomationEngine({
      endpointUrl: mock.endpointUrl,
      appDiscoverer: async (platform) => [
        { appId: platform === 'android' ? 'com.example.notes' : platform === 'linux' ? 'gnome-notes' : 'com.apple.Notes', name: 'Notes' },
        { appId: platform === 'android' ? 'com.android.chrome' : platform === 'linux' ? 'firefox' : 'com.apple.Safari', name: 'Browser' },
      ],
    });

    for (const platform of AUTOMATION_PLATFORMS) {
      const ownerId = `wf_${platform}`;
      const discovered = await engine.execute({ ownerId, platform, operation: 'discover_apps', args: { query: 'note' } });
      assert.equal(discovered.count, 1);
      const notesAppId = discovered.apps[0].appId;

      const created = await engine.execute({ ownerId, platform, operation: 'create_session', args: { appId: notesAppId } });
      const sessionId = created.session.sessionId;
      await engine.execute({ ownerId, sessionId, operation: 'launch_app', args: { appId: notesAppId } });
      await engine.execute({ ownerId, sessionId, operation: 'click_element', args: { selector: { strategy: 'id', value: 'new_note' } } });
      await engine.execute({ ownerId, sessionId, operation: 'input_text', args: { selector: { strategy: 'id', value: 'editor' }, text: 'ATAX unified test', clearExisting: true } });
      const props = await engine.execute({ ownerId, sessionId, operation: 'read_properties', args: { selector: { strategy: 'id', value: 'editor' }, attributes: ['text', 'enabled'] } });
      assert.equal(props.properties.text, 'ATAX unified test');
      await engine.execute({ ownerId, sessionId, operation: 'launch_app', args: { url: 'https://example.com' } });
      const term = await engine.execute({ ownerId, sessionId, operation: 'terminate_session' });
      assert.equal(term.status, 'terminated');
    }
  } finally {
    await mock.close();
  }
});

// 9. Legacy Android AccessibilityService Reconciliation (No Silent Fallback)
test('legacy Android adapter translates actions cleanly and prohibits silent fallback', () => {
  assert.equal(LEGACY_ANDROID_MIGRATION_POLICY.canonicalEngine, 'appium_uiautomator2');
  assert.equal(LEGACY_ANDROID_MIGRATION_POLICY.silentFallbackAllowed, false);

  const mappedClick = translateLegacyAndroidCommand(
    { action: 'ui_click', args: { viewId: 'com.android.chrome:id/search_box' } },
    { ownerId: 'wf_legacy', sessionId: 'atax_sess_1', deviceId: 'MOTO_G_21' }
  );
  assert.equal(mappedClick.operation, 'click_element');
  assert.equal(mappedClick.executionRoute, 'appium_uiautomator2');
  assert.deepEqual(mappedClick.args.selector, { strategy: 'id', value: 'com.android.chrome:id/search_box' });

  assert.throws(
    () => translateLegacyAndroidCommand({ action: 'ui_inspect' }, { ownerId: 'wf_legacy', allowSilentFallback: true }),
    (err) => err instanceof AutomationError && err.code === 'SECURITY_VIOLATION'
  );

  const adapter = createDriverAdapter('android');
  const caps = adapter.buildCapabilities({ appId: 'com.example.notes', udid: 'MOTO_G_21', skipDeviceInitialization: true });
  assert.equal(caps['appium:autoGrantPermissions'], false);
  assert.equal(caps['appium:udid'], 'MOTO_G_21');
  assert.equal(caps['appium:skipDeviceInitialization'], true);
});
