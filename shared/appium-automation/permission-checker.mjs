/**
 * Platform-Specific Permission Inspection for Unified Appium Automation.
 *
 * Security & Honesty Invariant:
 *  - NEVER report `granted: true` without concrete, verified evidence from the host or target.
 *  - Always classify into one of:
 *      granted | denied | unverified | unavailable | user_action_required
 */

import { execFile as cpExecFile } from 'node:child_process';
import {
  isTargetCompatibleWithHost,
  normalizeHostPlatform,
  normalizePermissionResult,
} from './appium-automation-contracts.mjs';

function defaultExecFile(bin, args = [], opts = {}) {
  return new Promise((resolve, reject) => {
    cpExecFile(
      bin,
      args,
      { timeout: opts.timeoutMs ?? 8000, env: opts.env || process.env, maxBuffer: 1024 * 1024 },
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

export function parseAdbDevicesOutput(stdout) {
  const lines = String(stdout || '').split(/\r?\n/);
  const devices = [];
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line || line.startsWith('List of devices') || line.startsWith('*')) continue;
    const parts = line.split(/\s+/);
    if (parts.length < 2) continue;
    const serial = parts[0];
    const state = parts[1];
    const meta = {};
    for (const token of parts.slice(2)) {
      const idx = token.indexOf(':');
      if (idx > 0) meta[token.slice(0, idx)] = token.slice(idx + 1);
    }
    devices.push({
      deviceId: serial,
      state,
      model: meta.model || null,
      product: meta.product || null,
      device: meta.device || null,
      transportId: meta.transport_id || null,
    });
  }
  return devices;
}

async function probeMacOsPermissions({ execFileFn, env }) {
  const checks = [];
  const missingRequirements = [];

  // 1. Accessibility probe via osascript (System Events UI scripting fails with -1719/-25211 when denied)
  let accessibilityState = 'unverified';
  try {
    await execFileFn('osascript', ['-e', 'tell application "System Events" to get name of first process whose frontmost is true'], {
      timeoutMs: 4000,
      env,
    });
    accessibilityState = 'granted';
    checks.push({ name: 'macos_accessibility', state: 'granted', detail: 'System Events accessibility probe succeeded' });
  } catch (err) {
    const msg = `${err?.stderr || ''} ${err?.message || ''}`.toLowerCase();
    if (msg.includes('not allowed assistive access') || msg.includes('1719') || msg.includes('25211') || msg.includes('not authorized')) {
      accessibilityState = 'denied';
      checks.push({ name: 'macos_accessibility', state: 'denied', detail: 'Accessibility permission denied by macOS TCC' });
      missingRequirements.push('macOS Privacy & Security -> Accessibility permission');
    } else {
      checks.push({ name: 'macos_accessibility', state: 'unverified', detail: String(err?.message || 'Probe failed') });
    }
  }

  // 2. Screen Recording probe via swift/python CoreGraphics preflight if available, otherwise unverified
  let screenRecordingState = 'unverified';
  try {
    const { stdout } = await execFileFn(
      'swift',
      ['-e', 'import CoreGraphics; print(CGPreflightScreenCaptureAccess() ? "GRANTED" : "DENIED")'],
      { timeoutMs: 6000, env }
    );
    const out = stdout.trim();
    if (out === 'GRANTED') {
      screenRecordingState = 'granted';
      checks.push({ name: 'macos_screen_recording', state: 'granted', detail: 'CGPreflightScreenCaptureAccess returned true' });
    } else if (out === 'DENIED') {
      screenRecordingState = 'denied';
      checks.push({ name: 'macos_screen_recording', state: 'denied', detail: 'CGPreflightScreenCaptureAccess returned false' });
      missingRequirements.push('macOS Privacy & Security -> Screen Recording permission');
    } else {
      checks.push({ name: 'macos_screen_recording', state: 'unverified', detail: `Unexpected preflight output: ${out}` });
    }
  } catch {
    checks.push({ name: 'macos_screen_recording', state: 'unverified', detail: 'Could not run CGPreflightScreenCaptureAccess probe' });
  }

  if (accessibilityState === 'denied') {
    return normalizePermissionResult({
      state: 'user_action_required',
      source: 'macos_tcc_probe',
      checks,
      missingRequirements,
      remediation: 'Open System Settings -> Privacy & Security -> Accessibility (and Screen Recording) and enable the ATAX worker / Xcode Helper.app.',
    });
  }
  if (screenRecordingState === 'denied') {
    return normalizePermissionResult({
      state: 'user_action_required',
      source: 'macos_tcc_probe',
      checks,
      missingRequirements,
      remediation: 'Open System Settings -> Privacy & Security -> Screen Recording and enable the ATAX worker for screenshots.',
    });
  }
  if (accessibilityState === 'granted' && screenRecordingState === 'granted') {
    return normalizePermissionResult({
      state: 'granted',
      source: 'macos_tcc_probe',
      checks,
      missingRequirements: [],
    });
  }

  return normalizePermissionResult({
    state: 'unverified',
    source: 'macos_tcc_probe',
    checks,
    missingRequirements: missingRequirements.length > 0 ? missingRequirements : ['Unverified macOS Accessibility or Screen Recording TCC grant'],
    remediation: 'Verify Accessibility and Screen Recording permissions in System Settings -> Privacy & Security.',
  });
}

async function probeLinuxPermissions({ execFileFn, env }) {
  const checks = [];
  const missingRequirements = [];

  const hasDisplay = Boolean(env.DISPLAY || env.WAYLAND_DISPLAY);
  checks.push({
    name: 'linux_desktop_session',
    state: hasDisplay ? 'granted' : 'unavailable',
    detail: hasDisplay ? `DISPLAY=${env.DISPLAY || ''} WAYLAND_DISPLAY=${env.WAYLAND_DISPLAY || ''}`.trim() : 'No graphical DISPLAY or WAYLAND_DISPLAY',
  });
  if (!hasDisplay) missingRequirements.push('Logged-in graphical desktop session (DISPLAY or WAYLAND_DISPLAY)');

  const hasDbus = Boolean(env.DBUS_SESSION_BUS_ADDRESS);
  checks.push({
    name: 'linux_dbus_session',
    state: hasDbus ? 'granted' : 'unavailable',
    detail: hasDbus ? 'DBUS_SESSION_BUS_ADDRESS is set' : 'DBUS_SESSION_BUS_ADDRESS is missing',
  });
  if (!hasDbus) missingRequirements.push('DBus session bus (DBUS_SESSION_BUS_ADDRESS)');

  if (!hasDisplay || !hasDbus) {
    return normalizePermissionResult({
      state: 'unavailable',
      source: 'linux_session_probe',
      checks,
      missingRequirements,
      remediation: 'Run the ATAX worker inside an active graphical X11/Wayland session with DBus and AT-SPI2 enabled.',
    });
  }

  // Probe AT-SPI2 bus reachability via dbus-send or gsettings
  let atspiState = 'unverified';
  try {
    const { stdout } = await execFileFn(
      'dbus-send',
      ['--session', '--dest=org.a11y.Bus', '--print-reply', '/org/a11y/bus', 'org.a11y.Bus.GetAddress'],
      { timeoutMs: 4000, env }
    );
    if (/unix:|abstract=/i.test(stdout)) {
      atspiState = 'granted';
      checks.push({ name: 'linux_atspi_bus', state: 'granted', detail: 'org.a11y.Bus responded with AT-SPI2 address' });
    } else {
      checks.push({ name: 'linux_atspi_bus', state: 'unverified', detail: 'Unexpected org.a11y.Bus response' });
    }
  } catch (err) {
    const msg = `${err?.stderr || ''} ${err?.message || ''}`.toLowerCase();
    if (msg.includes('serviceunknown') || msg.includes('not provided by any .service')) {
      atspiState = 'denied';
      checks.push({ name: 'linux_atspi_bus', state: 'denied', detail: 'AT-SPI2 accessibility bus is disabled or not installed' });
      missingRequirements.push('AT-SPI2 accessibility bus (install at-spi2-core and enable toolkit-accessibility)');
    } else {
      checks.push({ name: 'linux_atspi_bus', state: 'unverified', detail: String(err?.message || 'AT-SPI2 probe failed') });
    }
  }

  if (atspiState === 'granted') {
    return normalizePermissionResult({ state: 'granted', source: 'linux_atspi_probe', checks, missingRequirements: [] });
  }
  if (atspiState === 'denied') {
    return normalizePermissionResult({
      state: 'user_action_required',
      source: 'linux_atspi_probe',
      checks,
      missingRequirements,
      remediation: 'Enable Linux accessibility (gsettings set org.gnome.desktop.interface toolkit-accessibility true) and ensure at-spi2-core is running.',
    });
  }
  return normalizePermissionResult({
    state: 'unverified',
    source: 'linux_atspi_probe',
    checks,
    missingRequirements: ['AT-SPI2 accessibility bus could not be verified'],
    remediation: 'Verify AT-SPI2 is running in this desktop session.',
  });
}

async function probeAndroidPermissions({ execFileFn, env, deviceId = null }) {
  const checks = [];
  let stdout = '';
  try {
    const res = await execFileFn('adb', ['devices', '-l'], { timeoutMs: 5000, env });
    stdout = res.stdout;
    checks.push({ name: 'adb_binary', state: 'granted', detail: 'adb devices -l executed' });
  } catch (err) {
    return normalizePermissionResult({
      state: 'unavailable',
      source: 'android_adb_probe',
      checks: [{ name: 'adb_binary', state: 'unavailable', detail: String(err?.message || 'adb not found') }],
      missingRequirements: ['Android SDK Platform-Tools (adb) installed on host'],
      remediation: 'Install Android SDK Platform-Tools and ensure adb is on PATH.',
    });
  }

  const devices = parseAdbDevicesOutput(stdout);
  if (devices.length === 0) {
    return normalizePermissionResult({
      state: 'unavailable',
      source: 'android_adb_probe',
      checks: [...checks, { name: 'adb_device', state: 'unavailable', detail: 'No Android devices connected via ADB' }],
      missingRequirements: ['Connected Android device with USB/Wireless debugging enabled'],
      remediation: 'Connect an Android device via USB or wireless ADB debugging.',
    });
  }

  const selected = deviceId
    ? devices.find((d) => d.deviceId === deviceId)
    : devices.find((d) => d.state === 'device') || devices[0];

  if (!selected) {
    return normalizePermissionResult({
      state: 'unavailable',
      source: 'android_adb_probe',
      checks: [...checks, { name: 'adb_device', state: 'unavailable', detail: `Requested Android device "${deviceId}" not found` }],
      missingRequirements: [`Android device "${deviceId}" connected via ADB`],
      remediation: `Connect Android device "${deviceId}" and confirm it appears in "adb devices -l".`,
    });
  }

  if (selected.state === 'unauthorized') {
    return normalizePermissionResult({
      state: 'user_action_required',
      source: 'android_adb_probe',
      device: selected,
      checks: [...checks, { name: 'adb_authorization', state: 'user_action_required', detail: `Device ${selected.deviceId} is unauthorized` }],
      missingRequirements: [`Accept "Allow USB debugging" RSA prompt on Android device ${selected.deviceId}`],
      remediation: `Unlock Android device ${selected.deviceId} and tap "Allow" on the USB debugging authorization dialog.`,
    });
  }

  if (selected.state !== 'device') {
    return normalizePermissionResult({
      state: 'unavailable',
      source: 'android_adb_probe',
      device: selected,
      checks: [...checks, { name: 'adb_device_state', state: 'unavailable', detail: `Device ${selected.deviceId} is in state "${selected.state}"` }],
      missingRequirements: [`Android device ${selected.deviceId} online in ADB "device" state`],
      remediation: 'Reconnect USB cable or restart adb server so the device enters "device" state.',
    });
  }

  // Verify shell prop read on the authorized device
  let apiLevel = null;
  try {
    const sdkRes = await execFileFn('adb', ['-s', selected.deviceId, 'shell', 'getprop', 'ro.build.version.sdk'], { timeoutMs: 4000, env });
    const parsed = Number.parseInt(sdkRes.stdout.trim(), 10);
    if (Number.isInteger(parsed)) apiLevel = parsed;
    checks.push({ name: 'adb_shell_probe', state: 'granted', detail: `Authorized device ${selected.deviceId}${apiLevel ? ` (API ${apiLevel})` : ''}` });
  } catch (err) {
    return normalizePermissionResult({
      state: 'unverified',
      source: 'android_adb_probe',
      device: selected,
      checks: [...checks, { name: 'adb_shell_probe', state: 'unverified', detail: String(err?.message || 'adb shell probe failed') }],
      missingRequirements: ['Responsive ADB shell access on target Android device'],
    });
  }

  return normalizePermissionResult({
    state: 'granted',
    source: 'android_adb_probe',
    device: { ...selected, apiLevel },
    checks,
    missingRequirements: [],
  });
}

async function probeIosPermissions({ execFileFn, env, deviceId = null }) {
  const checks = [];
  const missingRequirements = [];

  try {
    const { stdout } = await execFileFn('xcode-select', ['-p'], { timeoutMs: 4000, env });
    const devDir = stdout.trim();
    if (!devDir || devDir.includes('CommandLineTools')) {
      return normalizePermissionResult({
        state: 'unavailable',
        source: 'ios_xcode_probe',
        checks: [{ name: 'xcode', state: 'unavailable', detail: `xcode-select points to "${devDir || 'none'}" (full Xcode.app required)` }],
        missingRequirements: ['Full Xcode installed and selected via xcode-select'],
        remediation: 'Install Xcode and run: sudo xcode-select -s /Applications/Xcode.app/Contents/Developer',
      });
    }
    checks.push({ name: 'xcode', state: 'granted', detail: devDir });
  } catch (err) {
    return normalizePermissionResult({
      state: 'unavailable',
      source: 'ios_xcode_probe',
      checks: [{ name: 'xcode', state: 'unavailable', detail: String(err?.message || 'xcode-select failed') }],
      missingRequirements: ['Xcode installed on macOS host'],
      remediation: 'Install Xcode from the Mac App Store and run xcode-select.',
    });
  }

  // Check booted simulators
  let bootedSimulators = [];
  try {
    const { stdout } = await execFileFn('xcrun', ['simctl', 'list', 'devices', 'booted', '-j'], { timeoutMs: 5000, env });
    const parsed = JSON.parse(stdout || '{}');
    for (const [runtime, list] of Object.entries(parsed.devices || {})) {
      for (const dev of list || []) {
        if (dev.state === 'Booted') {
          bootedSimulators.push({ deviceId: dev.udid, name: dev.name, runtime, kind: 'simulator' });
        }
      }
    }
  } catch {
    // simctl unavailable or parse failed
  }

  // If targeting a booted simulator explicitly (or no physical device requested and simulator is booted)
  if (deviceId) {
    const sim = bootedSimulators.find((s) => s.deviceId === deviceId);
    if (sim) {
      checks.push({ name: 'ios_simulator', state: 'granted', detail: `Booted simulator ${sim.name} (${sim.deviceId})` });
      return normalizePermissionResult({
        state: 'granted',
        source: 'ios_simctl_probe',
        device: sim,
        checks,
        missingRequirements: [],
      });
    }
  }

  // Check physical devices via devicectl or idevice_id
  let physicalDevices = [];
  try {
    const { stdout } = await execFileFn('idevice_id', ['-l'], { timeoutMs: 4000, env });
    physicalDevices = stdout.split(/\r?\n/).map((s) => s.trim()).filter(Boolean).map((udid) => ({ deviceId: udid, kind: 'physical' }));
  } catch {
    // idevice_id optional; try xcrun xctrace
    try {
      const { stdout } = await execFileFn('xcrun', ['xctrace', 'list', 'devices'], { timeoutMs: 5000, env });
      for (const line of stdout.split(/\r?\n/)) {
        const m = line.match(/^(.+?)\s+\((\d+\.\d+[^)]*)\)\s+\(([0-9A-Fa-f-]{20,})\)$/);
        if (m && !line.includes('Simulator')) {
          physicalDevices.push({ name: m[1].trim(), osVersion: m[2], deviceId: m[3], kind: 'physical' });
        }
      }
    } catch {
      // ignore
    }
  }

  const matchedPhysical = deviceId
    ? physicalDevices.find((d) => d.deviceId === deviceId)
    : physicalDevices[0] || null;

  if (matchedPhysical) {
    const hasSigningConfig = Boolean(env.ATAX_IOS_XCODE_ORG_ID || env.XCODE_ORG_ID || env.DEVELOPMENT_TEAM);
    checks.push({
      name: 'ios_wda_signing',
      state: hasSigningConfig ? 'unverified' : 'user_action_required',
      detail: hasSigningConfig
        ? 'Apple Development Team ID is configured; WebDriverAgent signing and iOS Developer Mode / UI Automation must be verified on-device.'
        : 'Missing Apple Development Team ID (ATAX_IOS_XCODE_ORG_ID / DEVELOPMENT_TEAM) for WebDriverAgent signing.',
    });
    if (!hasSigningConfig) {
      missingRequirements.push('Apple Development Team ID for WebDriverAgentRunner signing');
      missingRequirements.push('iOS Developer Mode ON and Settings -> Developer -> Enable UI Automation ON');
      return normalizePermissionResult({
        state: 'user_action_required',
        source: 'ios_device_probe',
        device: matchedPhysical,
        checks,
        missingRequirements,
        remediation: 'Enable Developer Mode & UI Automation on the iPhone, trust this Mac, and configure ATAX_IOS_XCODE_ORG_ID for WebDriverAgent signing.',
      });
    }
    return normalizePermissionResult({
      state: 'unverified',
      source: 'ios_device_probe',
      device: matchedPhysical,
      checks,
      missingRequirements: ['On-device iOS Developer Mode, Enable UI Automation, and WebDriverAgent trust cannot be confirmed without a live XCUITest session'],
      remediation: 'Ensure Developer Mode and UI Automation are enabled on the iPhone before starting an XCUITest session.',
    });
  }

  if (bootedSimulators.length > 0 && !deviceId) {
    checks.push({ name: 'ios_simulator', state: 'granted', detail: `Booted simulator ${bootedSimulators[0].name}` });
    return normalizePermissionResult({
      state: 'granted',
      source: 'ios_simctl_probe',
      device: bootedSimulators[0],
      checks,
      missingRequirements: [],
    });
  }

  return normalizePermissionResult({
    state: 'unavailable',
    source: 'ios_device_probe',
    checks: [...checks, { name: 'ios_target', state: 'unavailable', detail: deviceId ? `iOS device "${deviceId}" not found` : 'No booted iOS simulator or connected iPhone found' }],
    missingRequirements: ['Booted iOS Simulator or connected physical iPhone'],
    remediation: 'Boot an iOS Simulator via Xcode/simctl or connect a trusted physical iPhone via USB.',
  });
}

export function createPlatformPermissionChecker({
  hostPlatform = process.platform,
  execFileFn = defaultExecFile,
  env = process.env,
} = {}) {
  const host = normalizeHostPlatform(hostPlatform);

  return async function checkPermissions(targetPlatform, { deviceId = null } = {}) {
    const target = String(targetPlatform || '').trim().toLowerCase();
    if (!isTargetCompatibleWithHost(host, target)) {
      return normalizePermissionResult({
        state: 'unavailable',
        source: 'host_target_matrix',
        checks: [{ name: 'host_compatibility', state: 'unavailable', detail: `Host "${host}" cannot automate target "${target}".` }],
        missingRequirements: [`Compatible host OS for target "${target}"`],
        remediation: `Dispatch "${target}" automation to a compatible host worker.`,
      });
    }

    switch (target) {
      case 'macos':
        return probeMacOsPermissions({ execFileFn, env });
      case 'linux':
        return probeLinuxPermissions({ execFileFn, env });
      case 'android':
        return probeAndroidPermissions({ execFileFn, env, deviceId });
      case 'ios':
        return probeIosPermissions({ execFileFn, env, deviceId });
      default:
        return normalizePermissionResult({
          state: 'unavailable',
          source: 'unknown_platform',
          missingRequirements: [`Supported platform (got "${target}")`],
        });
    }
  };
}
