/**
 * Platform Driver Adapters for Appium-based ATAX Remote Automation.
 *
 * Encapsulates capability construction, selector translation, gesture
 * execution, app discovery normalization, and error classification for:
 *   - Android (UiAutomator2, including API 21 Moto G host-side options)
 *   - iOS (XCUITest via macOS host)
 *   - macOS (Mac2)
 *   - Linux (AT-SPI2: Linux / atspi2)
 */

import { AUTOMATION_DRIVERS, AutomationError } from './appium-automation-contracts.mjs';

function escapeXpathLiteral(value) {
  if (!value.includes("'")) return `'${value}'`;
  if (!value.includes('"')) return `"${value}"`;
  return `concat(${value.split("'").map((p) => `'${p}'`).join(`, "'", `)})`;
}

export function classifyDriverError(platform, err) {
  if (err instanceof AutomationError) return err;
  const raw = String(err?.message || err || '');
  const wdError = String(err?.wdError || '').toLowerCase();
  const lower = `${wdError} ${raw}`.toLowerCase();

  if (
    (lower.includes('accessibility') && (lower.includes('not granted') || lower.includes('denied') || lower.includes('disabled') || lower.includes('not enabled'))) ||
    lower.includes('permission denied') ||
    lower.includes('not authorized') ||
    lower.includes('full disk access') ||
    (lower.includes('at-spi') && lower.includes('unavailable'))
  ) {
    return new AutomationError('PERMISSION_DENIED', raw, { platform, requiresUserConsent: true, retryable: false });
  }
  if (
    lower.includes('developer mode') ||
    lower.includes('trust this computer') ||
    lower.includes('enable ui automation') ||
    lower.includes('device unauthorized') ||
    lower.includes('provisioning profile') ||
    lower.includes('signing for "webdriveragentrunner"')
  ) {
    return new AutomationError('USER_ACTION_REQUIRED', raw, { platform, requiresUserConsent: true, retryable: false });
  }
  if (
    wdError === 'no such element' ||
    lower.includes('no such element') ||
    lower.includes('element not found')
  ) {
    return new AutomationError('ELEMENT_NOT_FOUND', raw, { platform, retryable: false });
  }
  if (
    wdError === 'invalid session id' ||
    lower.includes('invalid session id') ||
    lower.includes('session is either terminated') ||
    lower.includes('no such session')
  ) {
    return new AutomationError('SESSION_EXPIRED', raw, { platform, retryable: false });
  }
  if (
    lower.includes('attribute') && (lower.includes('not supported') || lower.includes('unknown') || lower.includes('not available') || lower.includes('unsupported')) ||
    wdError === 'unsupported operation' ||
    wdError === 'unknown command'
  ) {
    return new AutomationError('ATTRIBUTE_UNSUPPORTED', raw, { platform, retryable: false });
  }
  if (
    lower.includes('econnrefused') ||
    lower.includes('fetch failed') ||
    lower.includes('econnreset') ||
    lower.includes('socket hang up')
  ) {
    return new AutomationError('SERVER_UNAVAILABLE', raw, { platform, retryable: true });
  }
  if (lower.includes('timeout') || lower.includes('aborted')) {
    return new AutomationError('TIMEOUT', raw, { platform, retryable: true });
  }
  return new AutomationError('DRIVER_ERROR', raw, { platform, wdError: wdError || undefined, retryable: false });
}

class BaseDriverAdapter {
  constructor(platform) {
    if (!AUTOMATION_DRIVERS[platform]) {
      throw new AutomationError('UNSUPPORTED_PLATFORM', `No driver adapter for platform "${platform}"`);
    }
    this.platform = platform;
    this.spec = AUTOMATION_DRIVERS[platform];
  }

  buildCapabilities(options = {}) {
    const caps = {
      platformName: this.spec.platformName,
      'appium:automationName': options.automationName || this.spec.automationName,
      'appium:newCommandTimeout': options.newCommandTimeoutSeconds ?? 120,
    };
    if (options.deviceName) caps['appium:deviceName'] = options.deviceName;
    if (options.udid) caps['appium:udid'] = options.udid;
    if (options.platformVersion) caps['appium:platformVersion'] = String(options.platformVersion);
    return caps;
  }

  translateSelector({ strategy, value }) {
    switch (strategy) {
      case 'accessibility_id': return { using: 'accessibility id', value };
      case 'id': return { using: 'id', value };
      case 'class_name': return { using: 'class name', value };
      case 'xpath': return { using: 'xpath', value };
      case 'text':
        return {
          using: 'xpath',
          value: `//*[@text=${escapeXpathLiteral(value)} or @label=${escapeXpathLiteral(value)} or @name=${escapeXpathLiteral(value)}]`,
        };
      case 'text_contains':
        return {
          using: 'xpath',
          value: `//*[contains(@text,${escapeXpathLiteral(value)}) or contains(@label,${escapeXpathLiteral(value)}) or contains(@name,${escapeXpathLiteral(value)})]`,
        };
      case 'role':
        return {
          using: 'xpath',
          value: `//*[@role=${escapeXpathLiteral(value)} or @class=${escapeXpathLiteral(value)}]`,
        };
      case 'predicate':
        throw new AutomationError('OPERATION_UNSUPPORTED', `Predicate selectors are not supported on ${this.platform}`);
      default:
        throw new AutomationError('INVALID_REQUEST', `Unknown selector strategy "${strategy}"`);
    }
  }

  buildScrollPayload({ direction = 'down', distance = 0.6 }) {
    const d = Math.min(0.95, Math.max(0.05, Number(distance) || 0.6));
    const coords = {
      down: { startX: 0.5, startY: 0.78, endX: 0.5, endY: Math.max(0.1, 0.78 - d * 0.65) },
      up: { startX: 0.5, startY: 0.25, endX: 0.5, endY: Math.min(0.9, 0.25 + d * 0.65) },
      left: { startX: 0.8, startY: 0.5, endX: Math.max(0.1, 0.8 - d * 0.65), endY: 0.5 },
      right: { startX: 0.2, startY: 0.5, endX: Math.min(0.9, 0.2 + d * 0.65), endY: 0.5 },
    };
    return coords[direction] || coords.down;
  }

  normalizeAppRecord(raw) {
    return {
      appId: String(raw.appId || raw.packageName || raw.bundleId || raw.id || ''),
      name: String(raw.name || raw.label || raw.appId || ''),
      platform: this.platform,
      ...(raw.deviceId ? { deviceId: String(raw.deviceId) } : {}),
      ...(raw.path ? { path: String(raw.path) } : {}),
      launchable: raw.launchable !== false,
    };
  }

  mapError(err) {
    return classifyDriverError(this.platform, err);
  }
}

export class AndroidUiAutomator2Adapter extends BaseDriverAdapter {
  constructor() { super('android'); }

  buildCapabilities(options = {}) {
    const caps = super.buildCapabilities(options);
    caps['appium:autoGrantPermissions'] = false;
    if (options.appId) caps['appium:appPackage'] = options.appId;
    if (options.appActivity) caps['appium:appActivity'] = options.appActivity;
    if (options.noReset !== undefined) caps['appium:noReset'] = Boolean(options.noReset);
    if (options.skipDeviceInitialization !== undefined) {
      caps['appium:skipDeviceInitialization'] = Boolean(options.skipDeviceInitialization);
    }
    if (options.uiautomator2ServerInstallTimeout !== undefined) {
      caps['appium:uiautomator2ServerInstallTimeout'] = Number(options.uiautomator2ServerInstallTimeout);
    }
    if (options.systemPort !== undefined) {
      caps['appium:systemPort'] = Number(options.systemPort);
    }
    return caps;
  }

  translateSelector({ strategy, value }) {
    if (strategy === 'id') return { using: 'id', value };
    if (strategy === 'text') return { using: '-android uiautomator', value: `new UiSelector().text(${JSON.stringify(value)})` };
    if (strategy === 'text_contains') return { using: '-android uiautomator', value: `new UiSelector().textContains(${JSON.stringify(value)})` };
    return super.translateSelector({ strategy, value });
  }

  buildLaunchScript(appId) { return { script: 'mobile: activateApp', args: [{ appId }] }; }
  buildTerminateScript(appId) { return { script: 'mobile: terminateApp', args: [{ appId }] }; }

  buildNavigateCommand(action) {
    if (action === 'notifications') return { script: 'mobile: openNotifications', args: [] };
    if (action === 'quick_settings') return { script: 'mobile: shell', args: [{ command: 'cmd statusbar expand-settings' }] };
    const keyCodes = { back: 4, home: 3, recents: 187 };
    if (!keyCodes[action]) throw new AutomationError('INVALID_REQUEST', `Unsupported Android navigation action "${action}"`);
    return { script: 'mobile: pressKey', args: [{ keycode: keyCodes[action] }] };
  }
}

export class IosXCUITestAdapter extends BaseDriverAdapter {
  constructor() { super('ios'); }

  buildCapabilities(options = {}) {
    const caps = super.buildCapabilities(options);
    caps['appium:autoAcceptAlerts'] = false;
    caps['appium:autoDismissAlerts'] = false;
    if (options.appId) caps['appium:bundleId'] = options.appId;
    if (options.wdaLocalPort) caps['appium:wdaLocalPort'] = Number(options.wdaLocalPort);
    if (options.xcodeOrgId) caps['appium:xcodeOrgId'] = options.xcodeOrgId;
    if (options.xcodeSigningId) caps['appium:xcodeSigningId'] = options.xcodeSigningId;
    if (options.updatedWDABundleId) caps['appium:updatedWDABundleId'] = options.updatedWDABundleId;
    if (options.showXcodeLog !== undefined) caps['appium:showXcodeLog'] = Boolean(options.showXcodeLog);
    return caps;
  }

  translateSelector({ strategy, value }) {
    if (strategy === 'predicate') return { using: '-ios predicate string', value };
    const escaped = value.replace(/"/g, '\\"');
    if (strategy === 'text') return { using: '-ios predicate string', value: `label == "${escaped}" OR value == "${escaped}" OR name == "${escaped}"` };
    if (strategy === 'text_contains') return { using: '-ios predicate string', value: `label CONTAINS[c] "${escaped}" OR name CONTAINS[c] "${escaped}"` };
    return super.translateSelector({ strategy, value });
  }

  buildLaunchScript(appId) { return { script: 'mobile: activateApp', args: [{ bundleId: appId }] }; }
  buildTerminateScript(appId) { return { script: 'mobile: terminateApp', args: [{ bundleId: appId }] }; }

  buildNavigateCommand(action) {
    if (action === 'home') return { script: 'mobile: pressButton', args: [{ name: 'home' }] };
    if (action === 'back') return { script: 'mobile: dragFromToForDuration', args: [{ fromX: 8, fromY: 400, toX: 300, toY: 400, duration: 0.2 }] };
    throw new AutomationError('OPERATION_UNSUPPORTED', `iOS XCUITest does not expose a generic "${action}" command`);
  }
}

export class MacOSMac2Adapter extends BaseDriverAdapter {
  constructor() { super('macos'); }

  buildCapabilities(options = {}) {
    const caps = super.buildCapabilities(options);
    if (options.appId) caps['appium:bundleId'] = options.appId;
    if (options.showServerLogs !== undefined) caps['appium:showServerLogs'] = Boolean(options.showServerLogs);
    if (options.serverStartupTimeout !== undefined) caps['appium:serverStartupTimeout'] = Number(options.serverStartupTimeout);
    if (options.prerun !== undefined) caps['appium:prerun'] = options.prerun;
    return caps;
  }

  translateSelector({ strategy, value }) {
    if (strategy === 'predicate') return { using: '-ios predicate string', value };
    if (strategy === 'role') return { using: 'xpath', value: `//XCUIElementType${value.replace(/^XCUIElementType/, '')}` };
    if (strategy === 'text') {
      return {
        using: 'xpath',
        value: `//*[@title=${escapeXpathLiteral(value)} or @label=${escapeXpathLiteral(value)} or @value=${escapeXpathLiteral(value)} or @identifier=${escapeXpathLiteral(value)}]`,
      };
    }
    if (strategy === 'text_contains') {
      return {
        using: 'xpath',
        value: `//*[contains(@title,${escapeXpathLiteral(value)}) or contains(@label,${escapeXpathLiteral(value)}) or contains(@value,${escapeXpathLiteral(value)})]`,
      };
    }
    return super.translateSelector({ strategy, value });
  }

  buildLaunchScript(appId) { return { script: 'macos: launchApp', args: [{ bundleId: appId }] }; }
  buildTerminateScript(appId) { return { script: 'macos: terminateApp', args: [{ bundleId: appId }] }; }

  buildNavigateCommand(action) {
    if (action === 'back') return { script: 'macos: keys', args: [{ keys: [{ key: '[', modifierFlags: 1 << 4 }] }] };
    throw new AutomationError('OPERATION_UNSUPPORTED', `macOS Mac2 does not expose a generic "${action}" command`);
  }
}

export class LinuxAtSpiAdapter extends BaseDriverAdapter {
  constructor() { super('linux'); }

  buildCapabilities(options = {}) {
    const caps = super.buildCapabilities(options);
    if (options.appId) {
      caps['appium:app'] = options.appId;
      // Support @itsmeaj/appium-linux-driver (`atspi2`) capability naming as well when automationName === 'atspi2'
      if (String(caps['appium:automationName']).toLowerCase() === 'atspi2') {
        caps['appium:appName'] = options.appId;
      }
    }
    if (options.appArgs) caps['appium:args'] = options.appArgs;
    if (options.display) caps['appium:display'] = options.display;
    if (options.linuxBackend) caps['appium:linuxBackend'] = options.linuxBackend;
    return caps;
  }

  translateSelector({ strategy, value }) {
    if (strategy === 'role') return { using: 'xpath', value: `//*[@role=${escapeXpathLiteral(value.toLowerCase())}]` };
    if (strategy === 'id') return { using: 'accessibility id', value };
    return super.translateSelector({ strategy, value });
  }

  buildLaunchScript(appId) { return { script: 'linux: launchApp', args: [{ app: appId }] }; }
  buildTerminateScript(appId) { return { script: 'linux: terminateApp', args: [{ app: appId }] }; }

  buildNavigateCommand(action) {
    if (action === 'back') return { script: 'linux: pressShortcut', args: [{ keys: ['Alt_L', 'Left'] }] };
    throw new AutomationError('OPERATION_UNSUPPORTED', `Linux AT-SPI2 driver does not expose a generic "${action}" command`);
  }
}

export function createDriverAdapter(platform) {
  switch (String(platform || '').toLowerCase()) {
    case 'android': return new AndroidUiAutomator2Adapter();
    case 'ios': return new IosXCUITestAdapter();
    case 'macos': return new MacOSMac2Adapter();
    case 'linux': return new LinuxAtSpiAdapter();
    default: throw new AutomationError('UNSUPPORTED_PLATFORM', `Unsupported automation platform "${platform}"`);
  }
}
