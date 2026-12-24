/**
 * Host-vs-Target Appium Driver Provisioning, Multi-Driver Inventory, and Health Verification.
 *
 * Responsibilities:
 *  - Distinguish host OS from target OS, target device, and required Appium driver.
 *  - Discover ALL installed and usable drivers in the host's Appium home (not just the host OS driver).
 *  - Verify Appium server & driver version compatibility (including Android 5.0.2 / API 21 pinning).
 *  - Probe host prerequisites (adb, ANDROID_HOME, JAVA_HOME, xcodebuild, xcrun, DBus/AT-SPI2).
 *  - Produce and execute reproducible, version-pinned installation and upgrade plans.
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile as cpExecFile } from 'node:child_process';
import {
  APPIUM_PROVISIONING_MANIFEST,
  AUTOMATION_DRIVERS,
  AutomationError,
  getCompatibleTargetsForHost,
  normalizeHostPlatform,
} from './appium-automation-contracts.mjs';

function defaultExecFile(bin, args = [], opts = {}) {
  return new Promise((resolve, reject) => {
    cpExecFile(bin, args, { timeout: opts.timeoutMs ?? 15000, env: opts.env || process.env, maxBuffer: 2 * 1024 * 1024 }, (err, stdout, stderr) => {
      if (err) {
        err.stdout = stdout;
        err.stderr = stderr;
        return reject(err);
      }
      resolve({ stdout: String(stdout || ''), stderr: String(stderr || '') });
    });
  });
}

export function parseSemver(raw) {
  const m = String(raw || '').trim().match(/(\d+)\.(\d+)\.(\d+)/);
  if (!m) return null;
  return { major: Number(m[1]), minor: Number(m[2]), patch: Number(m[3]), raw: m[0] };
}

export function compareSemver(a, b) {
  const pa = typeof a === 'string' ? parseSemver(a) : a;
  const pb = typeof b === 'string' ? parseSemver(b) : b;
  if (!pa || !pb) return 0;
  if (pa.major !== pb.major) return pa.major - pb.major;
  if (pa.minor !== pb.minor) return pa.minor - pb.minor;
  return pa.patch - pb.patch;
}

export function checkDriverCompatibility(driverKey, driverVersion, appiumVersion) {
  const spec = APPIUM_PROVISIONING_MANIFEST.drivers[driverKey];
  if (!spec) {
    return { compatible: false, reason: `Unknown driver "${driverKey}"`, api21Compatible: null };
  }
  const dv = parseSemver(driverVersion);
  const av = parseSemver(appiumVersion);
  if (!dv) {
    return { compatible: false, reason: `Unparseable driver version "${driverVersion}"`, api21Compatible: null };
  }

  let compatible = true;
  const warnings = [];

  if (driverKey === 'uiautomator2') {
    if (av && av.major === 3 && (dv.major < 5 || dv.major >= 9)) {
      compatible = false;
      warnings.push(`appium-uiautomator2-driver@${dv.raw} is incompatible with Appium ${av.major} (requires v5.x–v8.x).`);
    } else if (av && av.major === 2 && dv.major >= 5) {
      compatible = false;
      warnings.push(`appium-uiautomator2-driver@${dv.raw} requires Appium 3+ (found Appium 2).`);
    }
    const api21Compatible = dv.major < 6;
    if (!api21Compatible) {
      warnings.push(
        `appium-uiautomator2-driver@${dv.raw} dropped Android < 8.0 (API 26); pin to ${spec.version} for Android 5.0.2 (API 21) Moto G.`
      );
    }
    return { compatible, warnings, api21Compatible, minAndroidApi: api21Compatible ? 21 : 26 };
  }

  if (driverKey === 'mac2') {
    if (av && av.major === 3 && (dv.major < 3 || dv.major >= 5)) {
      compatible = false;
      warnings.push(`appium-mac2-driver@${dv.raw} is incompatible with Appium 3 (requires v3.x–v4.x).`);
    }
    return { compatible, warnings, api21Compatible: null };
  }

  if (driverKey === 'xcuitest') {
    if (av && av.major === 3 && dv.major < 10) {
      compatible = false;
      warnings.push(`appium-xcuitest-driver@${dv.raw} requires Appium 2; Appium 3 expects v10.x+.`);
    }
    return { compatible, warnings, api21Compatible: null };
  }

  if (driverKey === 'linux') {
    if (av && av.major >= 4) {
      warnings.push(`Linux AT-SPI2 driver@${dv.raw} has not been verified on Appium 4.`);
    }
    return { compatible, warnings, api21Compatible: null };
  }

  return { compatible, warnings, api21Compatible: null };
}

function readJsonSafe(filePath, fsApi = fs) {
  try {
    if (!fsApi.existsSync(filePath)) return null;
    return JSON.parse(fsApi.readFileSync(filePath, 'utf8'));
  } catch {
    return null;
  }
}

export function resolveAppiumPaths({ hostPlatform = process.platform, homeDir = os.homedir(), env = process.env, fsApi = fs } = {}) {
  const host = normalizeHostPlatform(hostPlatform);
  const binCandidates = [
    env.ATAX_APPIUM_BIN || null,
    path.join(homeDir, '.atax', 'automation', 'appium3', 'node_modules', '.bin', 'appium'),
    path.join(homeDir, '.atax', 'automation', 'appium', 'node_modules', '.bin', 'appium'),
    path.join(homeDir, '.atax-remote', 'runtimes', 'node24', 'bin', 'appium'),
  ].filter(Boolean);

  let appiumBin = 'appium';
  let appiumBinFound = false;
  let appiumVersion = null;

  for (const candidate of binCandidates) {
    if (fsApi.existsSync(candidate)) {
      appiumBin = candidate;
      appiumBinFound = true;
      const pkgPath = path.resolve(path.dirname(candidate), '..', 'appium', 'package.json');
      const altPkgPath = path.resolve(path.dirname(candidate), '..', 'lib', 'node_modules', 'appium', 'package.json');
      const pkg = readJsonSafe(pkgPath, fsApi) || readJsonSafe(altPkgPath, fsApi);
      if (pkg?.version) appiumVersion = pkg.version;
      break;
    }
  }

  const homeCandidates = [
    env.APPIUM_HOME || null,
    path.join(homeDir, '.atax', 'automation', 'appium-home'),
    host === 'macos' ? path.join(homeDir, '.atax', 'automation', 'appium-home-mac-appium3') : null,
    path.join(homeDir, '.appium'),
  ].filter(Boolean);

  let appiumHome = path.join(homeDir, '.atax', 'automation', 'appium-home');
  let appiumHomeExists = false;
  for (const h of homeCandidates) {
    if (fsApi.existsSync(h)) {
      appiumHome = h;
      appiumHomeExists = true;
      break;
    }
  }

  return { appiumBin, appiumBinFound, appiumVersion, appiumHome, appiumHomeExists, homeCandidates };
}

function findInstalledDriverInHomes(driverSpec, homes, fsApi = fs) {
  const pkgNames = [driverSpec.packageName, ...(driverSpec.alternatePackages || [])];
  for (const home of homes) {
    if (!home || !fsApi.existsSync(home)) continue;
    for (const pkgName of pkgNames) {
      const pkgPath = path.join(home, 'node_modules', ...pkgName.split('/'), 'package.json');
      const pkg = readJsonSafe(pkgPath, fsApi);
      if (pkg?.version) {
        return { installed: true, packageName: pkgName, version: pkg.version, appiumHome: home, packagePath: pkgPath };
      }
    }
  }
  return { installed: false, packageName: driverSpec.packageName, version: null, appiumHome: null, packagePath: null };
}

export async function checkHostPrerequisites(targetPlatform, {
  hostPlatform = process.platform,
  env = process.env,
  fsApi = fs,
  execFileFn = defaultExecFile,
} = {}) {
  const host = normalizeHostPlatform(hostPlatform);
  const target = String(targetPlatform || '').toLowerCase();
  const checks = [];
  const missing = [];

  if (!getCompatibleTargetsForHost(host).includes(target)) {
    return {
      met: false,
      checks: [{ name: 'host_compatibility', ok: false, detail: `Host "${host}" cannot drive target "${target}".` }],
      missing: [`Host "${host}" does not support target "${target}"`],
    };
  }

  if (target === 'android') {
    const androidHome = env.ANDROID_HOME || env.ANDROID_SDK_ROOT || '';
    const hasAndroidHome = Boolean(androidHome && fsApi.existsSync(androidHome));
    checks.push({ name: 'android_sdk_env', ok: hasAndroidHome, detail: hasAndroidHome ? androidHome : 'ANDROID_HOME/ANDROID_SDK_ROOT not set or missing' });
    if (!hasAndroidHome) missing.push('ANDROID_HOME or ANDROID_SDK_ROOT');

    let adbOk = false;
    let adbDetail = 'adb not found';
    try {
      const { stdout } = await execFileFn('adb', ['version'], { timeoutMs: 4000, env });
      adbOk = /Android Debug Bridge/i.test(stdout);
      adbDetail = stdout.trim().split('\n')[0] || 'adb available';
    } catch (err) {
      adbDetail = String(err?.message || 'adb unavailable');
    }
    checks.push({ name: 'adb', ok: adbOk, detail: adbDetail });
    if (!adbOk) missing.push('adb (Android SDK Platform-Tools)');

    const javaHome = env.JAVA_HOME || '';
    let javaOk = Boolean(javaHome && fsApi.existsSync(javaHome));
    let javaDetail = javaOk ? `JAVA_HOME=${javaHome}` : 'JAVA_HOME not set';
    if (!javaOk) {
      try {
        const { stderr, stdout } = await execFileFn('java', ['-version'], { timeoutMs: 4000, env });
        const line = (stderr || stdout).trim().split('\n')[0] || '';
        if (line) {
          javaOk = true;
          javaDetail = line;
        }
      } catch {
        // java missing
      }
    }
    checks.push({ name: 'java_jdk', ok: javaOk, detail: javaDetail });
    if (!javaOk) missing.push('Java JDK (JAVA_HOME)');
  }

  if (target === 'macos' || target === 'ios') {
    let xcodeOk = false;
    let xcodeDetail = 'xcodebuild not found';
    try {
      const { stdout } = await execFileFn('xcode-select', ['-p'], { timeoutMs: 4000, env });
      const devDir = stdout.trim();
      xcodeOk = Boolean(devDir && !devDir.includes('CommandLineTools'));
      xcodeDetail = devDir || 'xcode-select returned empty';
      if (!xcodeOk && devDir) {
        xcodeDetail = `xcode-select points to ${devDir} (full Xcode.app required)`;
      }
    } catch (err) {
      xcodeDetail = String(err?.message || 'xcode-select failed');
    }
    checks.push({ name: 'xcode', ok: xcodeOk, detail: xcodeDetail });
    if (!xcodeOk) missing.push('Full Xcode with xcode-select configured');

    if (target === 'ios') {
      let xcrunOk = false;
      let xcrunDetail = 'xcrun simctl unavailable';
      try {
        const { stdout } = await execFileFn('xcrun', ['simctl', 'help'], { timeoutMs: 4000, env });
        xcrunOk = Boolean(stdout);
        xcrunDetail = 'xcrun simctl available';
      } catch (err) {
        xcrunDetail = String(err?.message || 'xcrun failed');
      }
      checks.push({ name: 'xcrun_simctl', ok: xcrunOk, detail: xcrunDetail });
      if (!xcrunOk) missing.push('xcrun simctl / Xcode Command Line Tools');
    }
  }

  if (target === 'linux') {
    const hasDisplay = Boolean(env.DISPLAY || env.WAYLAND_DISPLAY);
    checks.push({
      name: 'graphical_session',
      ok: hasDisplay,
      detail: hasDisplay ? `DISPLAY=${env.DISPLAY || ''} WAYLAND_DISPLAY=${env.WAYLAND_DISPLAY || ''}`.trim() : 'Neither DISPLAY nor WAYLAND_DISPLAY is set',
    });
    if (!hasDisplay) missing.push('Active graphical desktop session (DISPLAY or WAYLAND_DISPLAY)');

    const hasDbus = Boolean(env.DBUS_SESSION_BUS_ADDRESS);
    checks.push({
      name: 'dbus_session',
      ok: hasDbus,
      detail: hasDbus ? 'DBUS_SESSION_BUS_ADDRESS present' : 'DBUS_SESSION_BUS_ADDRESS not set',
    });
    if (!hasDbus) missing.push('DBus session bus (DBUS_SESSION_BUS_ADDRESS)');
  }

  return { met: missing.length === 0, checks, missing };
}

/**
 * Full host-vs-target Appium environment discovery.
 * Inspects all drivers compatible with the host OS (never just the host OS's own driver).
 */
export async function discoverHostAppiumEnvironment({
  hostPlatform = process.platform,
  homeDir = os.homedir(),
  env = process.env,
  fsApi = fs,
  execFileFn = defaultExecFile,
  checkPrerequisites = true,
} = {}) {
  const host = normalizeHostPlatform(hostPlatform);
  const compatibleTargets = getCompatibleTargetsForHost(host);
  const paths = resolveAppiumPaths({ hostPlatform: host, homeDir, env, fsApi });

  let appiumVersion = paths.appiumVersion;
  let appiumExecutableAvailable = paths.appiumBinFound;
  if (!appiumVersion) {
    try {
      const { stdout } = await execFileFn(paths.appiumBin, ['--version'], { timeoutMs: 5000, env });
      const parsed = parseSemver(stdout);
      if (parsed) {
        appiumVersion = parsed.raw;
        appiumExecutableAvailable = true;
      }
    } catch {
      // appium binary not runnable
    }
  }

  const drivers = {};
  const readyTargets = [];

  for (const target of compatibleTargets) {
    const driverKey = AUTOMATION_DRIVERS[target]?.driverKey;
    const spec = APPIUM_PROVISIONING_MANIFEST.drivers[driverKey];
    if (!spec) continue;

    const found = findInstalledDriverInHomes(spec, paths.homeCandidates, fsApi);
    const compat = found.installed
      ? checkDriverCompatibility(driverKey, found.version, appiumVersion)
      : { compatible: false, warnings: [], api21Compatible: null };

    const prereqs = checkPrerequisites
      ? await checkHostPrerequisites(target, { hostPlatform: host, env, fsApi, execFileFn })
      : { met: null, checks: [], missing: [] };

    const ready = Boolean(
      appiumExecutableAvailable &&
      found.installed &&
      compat.compatible &&
      (prereqs.met === null || prereqs.met === true)
    );

    if (ready) readyTargets.push(target);

    drivers[target] = {
      targetPlatform: target,
      driverKey,
      automationName: spec.automationName,
      packageName: found.packageName,
      pinnedVersion: spec.version,
      installed: found.installed,
      installedVersion: found.version,
      appiumHome: found.appiumHome || paths.appiumHome,
      compatible: compat.compatible,
      compatibilityWarnings: compat.warnings || [],
      ...(compat.api21Compatible !== null ? { api21Compatible: compat.api21Compatible } : {}),
      prerequisitesMet: prereqs.met,
      missingPrerequisites: prereqs.missing,
      prerequisiteChecks: prereqs.checks,
      ready,
      upgradeAvailable: Boolean(found.installed && found.version !== spec.version),
    };
  }

  return {
    hostPlatform: host,
    compatibleTargets: [...compatibleTargets],
    readyTargets,
    appium: {
      bin: paths.appiumBin,
      executableAvailable: appiumExecutableAvailable,
      version: appiumVersion,
      pinnedVersion: APPIUM_PROVISIONING_MANIFEST.appium.version,
      appiumHome: paths.appiumHome,
      appiumHomeExists: paths.appiumHomeExists,
    },
    drivers,
    checkedAt: new Date().toISOString(),
  };
}

/**
 * Builds a deterministic, version-pinned provisioning plan for a host and target list.
 */
export function buildProvisioningPlan({
  hostPlatform = process.platform,
  targets = null,
  installDir = null,
  appiumHome = null,
  homeDir = os.homedir(),
  preferModernAndroidOnly = false,
} = {}) {
  const host = normalizeHostPlatform(hostPlatform);
  const allowedTargets = getCompatibleTargetsForHost(host);
  const requestedTargets = Array.isArray(targets) && targets.length > 0
    ? targets.map((t) => String(t || '').trim().toLowerCase())
    : [...allowedTargets];

  const unsupported = requestedTargets.filter((t) => !allowedTargets.includes(t));
  if (unsupported.length > 0) {
    throw new AutomationError(
      'UNSUPPORTED_PLATFORM',
      `Host "${host}" cannot provision targets: ${unsupported.join(', ')}. Supported: ${allowedTargets.join(', ') || 'none'}`
    );
  }

  const resolvedInstallDir = installDir || path.join(homeDir, '.atax', 'automation', 'appium3');
  const resolvedAppiumHome = appiumHome || path.join(homeDir, '.atax', 'automation', 'appium-home');
  const appiumBin = path.join(resolvedInstallDir, 'node_modules', '.bin', 'appium');

  const steps = [
    {
      id: 'install_appium_server',
      description: `Install pinned Appium server ${APPIUM_PROVISIONING_MANIFEST.appium.version}`,
      command: 'npm',
      args: [
        'install',
        '--prefix',
        resolvedInstallDir,
        '--no-audit',
        '--no-fund',
        `appium@${APPIUM_PROVISIONING_MANIFEST.appium.version}`,
      ],
      env: { APPIUM_HOME: resolvedAppiumHome },
    },
  ];

  const driverPlans = [];
  for (const target of requestedTargets) {
    const driverKey = AUTOMATION_DRIVERS[target].driverKey;
    const spec = APPIUM_PROVISIONING_MANIFEST.drivers[driverKey];
    const version = (driverKey === 'uiautomator2' && preferModernAndroidOnly)
      ? spec.modernVersion
      : spec.version;
    const pkgRef = `${spec.packageName}@${version}`;

    driverPlans.push({
      targetPlatform: target,
      driverKey,
      packageName: spec.packageName,
      version,
      api21Compatible: driverKey === 'uiautomator2' ? !preferModernAndroidOnly : null,
    });

    steps.push({
      id: `install_driver_${driverKey}`,
      targetPlatform: target,
      driverKey,
      description: `Install pinned ${driverKey} driver (${pkgRef}) into ${resolvedAppiumHome}`,
      command: appiumBin,
      args: ['driver', 'install', '--source=npm', pkgRef],
      env: { APPIUM_HOME: resolvedAppiumHome },
    });
  }

  steps.push({
    id: 'verify_installed_drivers',
    description: 'List installed drivers in JSON format for verification',
    command: appiumBin,
    args: ['driver', 'list', '--installed', '--json'],
    env: { APPIUM_HOME: resolvedAppiumHome },
  });

  return {
    schemaVersion: APPIUM_PROVISIONING_MANIFEST.schemaVersion,
    hostPlatform: host,
    installDir: resolvedInstallDir,
    appiumHome: resolvedAppiumHome,
    appiumBin,
    appiumVersion: APPIUM_PROVISIONING_MANIFEST.appium.version,
    drivers: driverPlans,
    steps,
  };
}

/**
 * Executes a provisioning plan with structured failure reporting.
 */
export async function executeProvisioningPlan(plan, {
  execFileFn = defaultExecFile,
  fsApi = fs,
  env = process.env,
  dryRun = false,
} = {}) {
  if (!dryRun) {
    fsApi.mkdirSync(plan.installDir, { recursive: true });
    fsApi.mkdirSync(plan.appiumHome, { recursive: true });
  }

  const results = [];
  for (const step of plan.steps) {
    if (dryRun) {
      results.push({ id: step.id, status: 'dry_run', command: [step.command, ...step.args].join(' ') });
      continue;
    }
    try {
      const res = await execFileFn(step.command, step.args, {
        timeoutMs: 180_000,
        env: { ...env, ...step.env },
      });
      results.push({
        id: step.id,
        status: 'succeeded',
        stdout: res.stdout.slice(-1000),
      });
    } catch (err) {
      const stderr = String(err?.stderr || err?.message || err);
      // Treat already-installed driver cleanly unless it's a real failure
      if (step.id.startsWith('install_driver_') && /already installed/i.test(stderr)) {
        results.push({ id: step.id, status: 'already_installed', detail: stderr.slice(-400) });
        continue;
      }
      results.push({
        id: step.id,
        status: 'failed',
        error: stderr.slice(-1000),
      });
      return {
        ok: false,
        failedStep: step.id,
        error: `Provisioning failed at step "${step.id}": ${stderr.slice(-500)}`,
        results,
      };
    }
  }

  return { ok: true, dryRun, results };
}
