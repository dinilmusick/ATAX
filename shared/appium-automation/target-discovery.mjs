/**
 * Target-Specific Device and Application Discovery for Unified Appium Automation.
 *
 * Guarantees:
 *  - macOS/Linux host native app inventory is ONLY returned for the host's own desktop target.
 *  - Requesting `android` target queries connected ADB devices and launchable packages on the selected device.
 *  - Requesting `ios` target requires a macOS host, discovers iOS simulators / connected iPhones,
 *    and respects Apple's sandboxing boundaries (never promises arbitrary third-party enumeration on real iOS devices).
 *  - Missing or disconnected targets return explicit structured errors.
 */

import { execFile as cpExecFile } from 'node:child_process';
import {
  AutomationError,
  isTargetCompatibleWithHost,
  normalizeHostPlatform,
} from './appium-automation-contracts.mjs';
import { parseAdbDevicesOutput } from './permission-checker.mjs';

function defaultExecFile(bin, args = [], opts = {}) {
  return new Promise((resolve, reject) => {
    cpExecFile(
      bin,
      args,
      { timeout: opts.timeoutMs ?? 10000, env: opts.env || process.env, maxBuffer: 4 * 1024 * 1024 },
      (err, stdout, stderr) => {
        if (err) {
          err.stdout = stdout;
          err.stderr = stderr;
          return reject(err);
        }
        resolve({ stdout: String(stdout || ''), stderr: String(stderr || '') });
      }
    );
  });
}

async function discoverAndroidTargets({ execFileFn, env }) {
  let stdout = '';
  try {
    const res = await execFileFn('adb', ['devices', '-l'], { timeoutMs: 6000, env });
    stdout = res.stdout;
  } catch (err) {
    throw new AutomationError(
      'TARGET_UNAVAILABLE',
      `ADB is unavailable on this host: ${err?.message || err}`,
      { platform: 'android' }
    );
  }

  const devices = parseAdbDevicesOutput(stdout);
  const enriched = [];
  for (const d of devices) {
    let osVersion = null;
    let apiLevel = null;
    if (d.state === 'device') {
      try {
        const [rel, sdk] = await Promise.all([
          execFileFn('adb', ['-s', d.deviceId, 'shell', 'getprop', 'ro.build.version.release'], { timeoutMs: 4000, env }),
          execFileFn('adb', ['-s', d.deviceId, 'shell', 'getprop', 'ro.build.version.sdk'], { timeoutMs: 4000, env }),
        ]);
        osVersion = rel.stdout.trim() || null;
        const parsedSdk = Number.parseInt(sdk.stdout.trim(), 10);
        if (Number.isInteger(parsedSdk)) apiLevel = parsedSdk;
      } catch {
        // Keep basic device record if prop lookup fails
      }
    }
    enriched.push({
      platform: 'android',
      deviceId: d.deviceId,
      name: d.model || d.device || d.deviceId,
      state: d.state,
      authorized: d.state === 'device',
      osVersion,
      apiLevel,
      kind: d.deviceId.startsWith('emulator-') ? 'emulator' : 'physical',
    });
  }
  return enriched;
}

async function discoverIosTargets({ execFileFn, env }) {
  const targets = [];

  // 1. iOS Simulators via xcrun simctl
  try {
    const { stdout } = await execFileFn('xcrun', ['simctl', 'list', 'devices', '-j'], { timeoutMs: 6000, env });
    const parsed = JSON.parse(stdout || '{}');
    for (const [runtime, devices] of Object.entries(parsed.devices || {})) {
      if (!/iOS/i.test(runtime)) continue;
      for (const dev of devices || []) {
        if (dev.isAvailable === false) continue;
        targets.push({
          platform: 'ios',
          deviceId: dev.udid,
          name: dev.name,
          state: dev.state === 'Booted' ? 'booted' : String(dev.state || 'shutdown').toLowerCase(),
          authorized: dev.state === 'Booted',
          runtime,
          kind: 'simulator',
        });
      }
    }
  } catch {
    // simctl unavailable
  }

  // 2. Physical iOS devices via idevice_id or xcrun xctrace
  const seenIds = new Set(targets.map((t) => t.deviceId));
  try {
    const { stdout } = await execFileFn('idevice_id', ['-l'], { timeoutMs: 4000, env });
    for (const line of stdout.split(/\r?\n/)) {
      const udid = line.trim();
      if (udid && !seenIds.has(udid)) {
        seenIds.add(udid);
        targets.push({
          platform: 'ios',
          deviceId: udid,
          name: `iOS Device (${udid.slice(0, 8)})`,
          state: 'connected',
          authorized: null, // Requires Developer Mode + WDA signing verification
          kind: 'physical',
        });
      }
    }
  } catch {
    try {
      const { stdout } = await execFileFn('xcrun', ['xctrace', 'list', 'devices'], { timeoutMs: 6000, env });
      for (const line of stdout.split(/\r?\n/)) {
        const m = line.match(/^(.+?)\s+\((\d+\.\d+[^)]*)\)\s+\(([0-9A-Fa-f-]{20,})\)$/);
        if (m && !line.includes('Simulator') && !seenIds.has(m[3])) {
          seenIds.add(m[3]);
          targets.push({
            platform: 'ios',
            deviceId: m[3],
            name: m[1].trim(),
            osVersion: m[2],
            state: 'connected',
            authorized: null,
            kind: 'physical',
          });
        }
      }
    } catch {
      // ignore
    }
  }

  return targets;
}

export async function discoverTargets({
  hostPlatform = process.platform,
  targetPlatform = null,
  execFileFn = defaultExecFile,
  env = process.env,
} = {}) {
  const host = normalizeHostPlatform(hostPlatform);
  const target = targetPlatform ? String(targetPlatform).trim().toLowerCase() : host;

  if (!isTargetCompatibleWithHost(host, target)) {
    throw new AutomationError(
      'TARGET_UNAVAILABLE',
      `Host "${host}" cannot discover or drive targets for platform "${target}".`,
      { hostPlatform: host, targetPlatform: target }
    );
  }

  if (target === 'macos') {
    return [{ platform: 'macos', deviceId: 'local-macos-host', name: 'Local macOS Desktop', state: 'online', authorized: true, kind: 'host' }];
  }
  if (target === 'linux') {
    return [{ platform: 'linux', deviceId: 'local-linux-host', name: 'Local Linux Desktop', state: 'online', authorized: true, kind: 'host' }];
  }
  if (target === 'android') {
    return discoverAndroidTargets({ execFileFn, env });
  }
  if (target === 'ios') {
    return discoverIosTargets({ execFileFn, env });
  }
  throw new AutomationError('UNSUPPORTED_PLATFORM', `Unsupported target platform "${target}"`);
}

function parseAndroidPackages(stdout, deviceId) {
  const packages = new Set();
  for (const rawLine of String(stdout || '').split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    // Matches `package:com.example.app` or `com.example.app/.MainActivity`
    const pkgMatch = line.match(/^package:([a-zA-Z0-9._-]+)$/);
    if (pkgMatch) {
      packages.add(pkgMatch[1]);
      continue;
    }
    const actMatch = line.match(/^([a-zA-Z0-9._-]+)\/[^\s]+$/);
    if (actMatch) {
      packages.add(actMatch[1]);
    }
  }
  return [...packages].sort().map((pkg) => ({
    appId: pkg,
    packageName: pkg,
    name: pkg.split('.').pop() || pkg,
    platform: 'android',
    deviceId,
    launchable: true,
  }));
}

async function discoverAndroidApps({ deviceId = null, execFileFn, env }) {
  const targets = await discoverAndroidTargets({ execFileFn, env });
  if (targets.length === 0) {
    throw new AutomationError('DEVICE_NOT_FOUND', 'No Android devices are connected via ADB.', { platform: 'android' });
  }

  const selected = deviceId
    ? targets.find((t) => t.deviceId === deviceId)
    : targets.find((t) => t.authorized) || targets[0];

  if (!selected) {
    throw new AutomationError('DEVICE_NOT_FOUND', `Android device "${deviceId}" is not connected.`, { platform: 'android', deviceId });
  }
  if (selected.state === 'unauthorized') {
    throw new AutomationError(
      'USER_ACTION_REQUIRED',
      `Android device "${selected.deviceId}" is unauthorized. Accept the USB debugging prompt on the device.`,
      { platform: 'android', deviceId: selected.deviceId }
    );
  }
  if (!selected.authorized) {
    throw new AutomationError(
      'TARGET_UNAVAILABLE',
      `Android device "${selected.deviceId}" is in state "${selected.state}".`,
      { platform: 'android', deviceId: selected.deviceId, state: selected.state }
    );
  }

  // Prefer launcher activity query (API 24+); fall back cleanly to `pm list packages` for API 21 (Android 5.0.2 Moto G)
  let apps = [];
  try {
    const res = await execFileFn(
      'adb',
      ['-s', selected.deviceId, 'shell', 'cmd', 'package', 'query-activities', '--brief', '-a', 'android.intent.action.MAIN', '-c', 'android.intent.category.LAUNCHER'],
      { timeoutMs: 8000, env }
    );
    apps = parseAndroidPackages(res.stdout, selected.deviceId);
  } catch {
    // Fallback for API 21-23 where `cmd package` does not exist
  }

  if (apps.length === 0) {
    try {
      const res = await execFileFn('adb', ['-s', selected.deviceId, 'shell', 'pm', 'list', 'packages'], { timeoutMs: 8000, env });
      apps = parseAndroidPackages(res.stdout, selected.deviceId);
    } catch (err) {
      throw new AutomationError(
        'DRIVER_ERROR',
        `Failed to query packages on Android device "${selected.deviceId}": ${err?.message || err}`,
        { platform: 'android', deviceId: selected.deviceId }
      );
    }
  }

  return {
    apps,
    device: selected,
  };
}

async function discoverIosApps({ deviceId = null, execFileFn, env }) {
  const targets = await discoverIosTargets({ execFileFn, env });
  if (targets.length === 0) {
    throw new AutomationError(
      'DEVICE_NOT_FOUND',
      'No iOS simulator or connected iPhone was found on this macOS host.',
      { platform: 'ios' }
    );
  }

  const selected = deviceId
    ? targets.find((t) => t.deviceId === deviceId)
    : targets.find((t) => t.kind === 'simulator' && t.state === 'booted') || targets[0];

  if (!selected) {
    throw new AutomationError('DEVICE_NOT_FOUND', `iOS target "${deviceId}" is not connected or available.`, { platform: 'ios', deviceId });
  }

  if (selected.kind === 'simulator' && selected.state === 'booted') {
    try {
      // `xcrun simctl listapps` outputs OpenStep plist; convert via plutil -convert json
      const { stdout } = await execFileFn(
        'xcrun',
        ['simctl', 'listapps', selected.deviceId],
        { timeoutMs: 8000, env }
      );
      const bundleMatches = [...stdout.matchAll(/CFBundleIdentifier\s*=\s*"?([^";\n]+)"?;/g)];
      const apps = [...new Set(bundleMatches.map((m) => m[1].trim()))].sort().map((bundleId) => ({
        appId: bundleId,
        bundleId,
        name: bundleId.split('.').pop() || bundleId,
        platform: 'ios',
        deviceId: selected.deviceId,
        launchable: true,
      }));
      return { apps, device: selected, platformLimitation: null };
    } catch {
      return {
        apps: [],
        device: selected,
        platformLimitation: 'Simulator app listing via xcrun simctl listapps was unavailable; pass an explicit bundleId to launch_app/create_session.',
      };
    }
  }

  // Physical iOS device: respect Apple platform restrictions (do not promise arbitrary third-party app enumeration)
  return {
    apps: [],
    device: selected,
    platformLimitation:
      'Apple iOS sandboxing restricts arbitrary third-party app enumeration on physical devices. ' +
      'Provide an explicit bundleId (for example, com.apple.mobilenotes or com.apple.mobilesafari) to create_session or launch_app.',
  };
}

/**
 * Creates a target-aware appDiscoverer callback for AppiumAutomationEngine.
 * Strictly separates host desktop inventory from connected Android/iOS device discovery.
 */
export function createTargetAwareAppDiscoverer({
  hostPlatform = process.platform,
  nativeAppInventoryProvider = null,
  execFileFn = defaultExecFile,
  env = process.env,
} = {}) {
  const host = normalizeHostPlatform(hostPlatform);

  return async function discoverApps(targetPlatform, { query = '', limit = 50, deviceId = null } = {}) {
    const target = String(targetPlatform || '').trim().toLowerCase();
    if (!isTargetCompatibleWithHost(host, target)) {
      throw new AutomationError(
        'TARGET_UNAVAILABLE',
        `Host "${host}" cannot discover applications for target "${target}".`,
        { hostPlatform: host, targetPlatform: target }
      );
    }

    if (target === 'macos' || target === 'linux') {
      if (target !== host) {
        throw new AutomationError(
          'TARGET_UNAVAILABLE',
          `Cannot use "${host}" host native app inventory for "${target}" target.`,
          { hostPlatform: host, targetPlatform: target }
        );
      }
      if (typeof nativeAppInventoryProvider !== 'function') return [];
      const inv = nativeAppInventoryProvider();
      const apps = Array.isArray(inv?.apps) ? inv.apps : Array.isArray(inv) ? inv : [];
      const q = String(query || '').trim().toLowerCase();
      return apps
        .filter((a) => !q || String(a.name || '').toLowerCase().includes(q) || String(a.bundleId || a.appId || '').toLowerCase().includes(q))
        .slice(0, limit)
        .map((a) => ({
          appId: a.bundleId || a.appId || a.id || a.name,
          name: a.name || a.bundleId || a.appId,
          path: a.path || null,
          platform: target,
          deviceId: `local-${host}-host`,
          launchable: true,
        }));
    }

    if (target === 'android') {
      return discoverAndroidApps({ deviceId, execFileFn, env });
    }

    if (target === 'ios') {
      return discoverIosApps({ deviceId, execFileFn, env });
    }

    throw new AutomationError('UNSUPPORTED_PLATFORM', `Unsupported target platform "${target}"`);
  };
}
