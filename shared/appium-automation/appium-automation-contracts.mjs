/**
 * Canonical Unified Appium Automation Contracts for ATAX Remote.
 *
 * Execution topology:
 *   Techne Workflow -> Selected macOS/Linux Host -> Local Appium Server (127.0.0.1)
 *     -> Target-Specific Driver -> Operating System or Connected Device
 *
 * Cloudflare ATAX remains the thin orchestration and routing layer.
 */

export const AUTOMATION_PLATFORMS = Object.freeze(['android', 'ios', 'macos', 'linux']);
export const HOST_PLATFORMS = Object.freeze(['macos', 'linux', 'windows']);

export const PERMISSION_STATES = Object.freeze([
  'granted',
  'denied',
  'unverified',
  'unavailable',
  'user_action_required',
]);

/**
 * Host OS -> Target OS compatibility matrix.
 * A host can only automate targets whose Appium driver and toolchain run on that host.
 */
export const HOST_COMPATIBLE_TARGETS = Object.freeze({
  macos: Object.freeze(['macos', 'android', 'ios']),
  linux: Object.freeze(['linux', 'android']),
  windows: Object.freeze(['android']),
});

export function normalizeHostPlatform(raw = process.platform) {
  const value = String(raw || '').trim().toLowerCase();
  if (value === 'darwin' || value === 'macos' || value === 'mac') return 'macos';
  if (value === 'linux') return 'linux';
  if (value === 'win32' || value === 'windows') return 'windows';
  return value || 'unknown';
}

export function getCompatibleTargetsForHost(hostPlatform = process.platform) {
  const host = normalizeHostPlatform(hostPlatform);
  return HOST_COMPATIBLE_TARGETS[host] || Object.freeze([]);
}

export function isTargetCompatibleWithHost(hostPlatform, targetPlatform) {
  const target = String(targetPlatform || '').trim().toLowerCase();
  return getCompatibleTargetsForHost(hostPlatform).includes(target);
}

/**
 * Version-pinned Appium server & driver provisioning manifest.
 *
 * Key compatibility rationale:
 *  - Appium 3.9.1 is the pinned stable Appium 3 release (Node >= 20.19, npm >= 10).
 *  - appium-uiautomator2-driver@5.0.0 is pinned for Android 5.0.2 (API 21) Moto G
 *    compatibility on Appium 3 (v6.0.0+ dropped Android < 8.0 / API 26; v9.0.0+ requires Appium 4).
 *  - appium-mac2-driver@4.5.1 is pinned for Appium 3 (v5.0.0+ requires Appium 4).
 *  - appium-xcuitest-driver@12.13.3 is pinned for Appium 3 (v10.x-12.x support Appium 3).
 *  - Linux AT-SPI2 supports @itsmeaj/appium-linux-driver@0.0.55 (X11 + Wayland) and
 *    official appium-linux-driver (emerging).
 */
export const APPIUM_PROVISIONING_MANIFEST = Object.freeze({
  schemaVersion: 'atax-appium-provisioning-v1',
  appium: Object.freeze({
    packageName: 'appium',
    version: '3.9.1',
    major: 3,
    minNodeVersion: '20.19.0',
    minNpmVersion: '10.0.0',
  }),
  drivers: Object.freeze({
    mac2: Object.freeze({
      driverKey: 'mac2',
      targetPlatform: 'macos',
      packageName: 'appium-mac2-driver',
      version: '4.5.1',
      appiumMajor: 3,
      supportedHosts: Object.freeze(['macos']),
      automationName: 'Mac2',
      installArgs: Object.freeze(['driver', 'install', '--source=npm', 'appium-mac2-driver@4.5.1']),
      prerequisites: Object.freeze([
        'macOS host with full Xcode installed',
        'xcode-select configured to /Applications/Xcode.app/Contents/Developer',
        'macOS Accessibility and Screen Recording permissions granted by user',
      ]),
    }),
    uiautomator2: Object.freeze({
      driverKey: 'uiautomator2',
      targetPlatform: 'android',
      packageName: 'appium-uiautomator2-driver',
      version: '5.0.0',
      modernVersion: '8.7.1',
      appiumMajor: 3,
      supportedHosts: Object.freeze(['macos', 'linux', 'windows']),
      automationName: 'UiAutomator2',
      minAndroidApi: 21,
      minAndroidVersion: '5.0',
      maxApi21CompatibleMajor: 5,
      installArgs: Object.freeze(['driver', 'install', '--source=npm', 'appium-uiautomator2-driver@5.0.0']),
      api21CompatibilityNote:
        'Pinned to 5.0.0 for Appium 3 + Android 5.0.2 (API 21, Moto G) compatibility. ' +
        'appium-uiautomator2-driver >= 6.0.0 dropped Android < 8.0 (API 26); >= 9.0.0 requires Appium 4.',
      prerequisites: Object.freeze([
        'Android SDK Platform-Tools (adb) installed and on PATH or under ANDROID_HOME',
        'ANDROID_HOME or ANDROID_SDK_ROOT environment variable set',
        'Java JDK installed with JAVA_HOME set (JDK 8 for SDK build-tools < 30; JDK 11+ for modern SDK tools)',
        'Target Android device connected with USB/Wireless debugging enabled and RSA key authorized',
      ]),
    }),
    xcuitest: Object.freeze({
      driverKey: 'xcuitest',
      targetPlatform: 'ios',
      packageName: 'appium-xcuitest-driver',
      version: '12.13.3',
      appiumMajor: 3,
      supportedHosts: Object.freeze(['macos']),
      automationName: 'XCUITest',
      installArgs: Object.freeze(['driver', 'install', '--source=npm', 'appium-xcuitest-driver@12.13.3']),
      prerequisites: Object.freeze([
        'macOS host with Xcode and Command Line Tools (xcrun simctl / devicectl)',
        'iOS Simulator runtime or paired physical iPhone with Trust This Computer',
        'Physical iPhone: Developer Mode ON, Enable UI Automation ON, and signed WebDriverAgentRunner provisioning profile',
      ]),
    }),
    linux: Object.freeze({
      driverKey: 'linux',
      targetPlatform: 'linux',
      packageName: '@itsmeaj/appium-linux-driver',
      alternatePackages: Object.freeze(['appium-linux-driver']),
      version: '0.0.55',
      appiumMajor: 3,
      supportedHosts: Object.freeze(['linux']),
      automationName: 'Linux',
      alternateAutomationNames: Object.freeze(['atspi2']),
      installArgs: Object.freeze(['driver', 'install', '--source=npm', '@itsmeaj/appium-linux-driver@0.0.55']),
      prerequisites: Object.freeze([
        'Logged-in Linux graphical desktop session (DISPLAY or WAYLAND_DISPLAY)',
        'DBus session bus (DBUS_SESSION_BUS_ADDRESS)',
        'AT-SPI2 accessibility registry (at-spi2-core)',
        'XDG Desktop Portal packages when running under Wayland',
      ]),
    }),
  }),
});

export const AUTOMATION_DRIVERS = Object.freeze({
  android: Object.freeze({
    driverKey: 'uiautomator2',
    automationName: 'UiAutomator2',
    platformName: 'Android',
    maturity: 'ga_official',
    pinnedVersion: APPIUM_PROVISIONING_MANIFEST.drivers.uiautomator2.version,
    installCommand: 'appium driver install --source=npm appium-uiautomator2-driver@5.0.0',
    requiresHost: Object.freeze(['macos', 'linux', 'windows']),
    permissionModel:
      'Host-side USB/Wireless ADB debugging authorization + user consent; ' +
      'on-device AccessibilityService is an explicit opt-in compatibility scope only (no silent fallback).',
    limitations: Object.freeze([
      'Requires ADB device authorization accepted interactively by the device owner.',
      'Android 5.0.2 (API 21) requires host-side appium-uiautomator2-driver < 6.0.0 (pinned at 5.0.0 on Appium 3).',
      'Background Activity launches on Android 10+ may require user action via notification.',
      'FLAG_SECURE windows return blank/blocked screenshots by OS policy.',
    ]),
  }),
  ios: Object.freeze({
    driverKey: 'xcuitest',
    automationName: 'XCUITest',
    platformName: 'iOS',
    maturity: 'ga_official',
    pinnedVersion: APPIUM_PROVISIONING_MANIFEST.drivers.xcuitest.version,
    installCommand: 'appium driver install --source=npm appium-xcuitest-driver@12.13.3',
    requiresHost: Object.freeze(['macos']),
    permissionModel:
      'macOS host with Xcode + iOS Developer Mode ON, Enable UI Automation ON, Trust This Computer, ' +
      'and valid WebDriverAgentRunner provisioning profile for physical devices.',
    limitations: Object.freeze([
      'Requires macOS host with Xcode; Appium never runs inside the iOS companion app.',
      'Physical devices require signed WebDriverAgentRunner provisioning profile and passcode/Touch ID handling.',
      'iOS sandboxing prohibits arbitrary third-party app enumeration on physical devices.',
      'iOS 15+ displays "Automation Running" overlay during active sessions (not shown in screenshots).',
      'No public XCTest API for toggling Wi-Fi or cellular radio on real devices.',
    ]),
  }),
  macos: Object.freeze({
    driverKey: 'mac2',
    automationName: 'Mac2',
    platformName: 'Mac',
    maturity: 'ga_official',
    pinnedVersion: APPIUM_PROVISIONING_MANIFEST.drivers.mac2.version,
    installCommand: 'appium driver install --source=npm appium-mac2-driver@4.5.1',
    requiresHost: Object.freeze(['macos']),
    permissionModel:
      'macOS Privacy & Security -> Accessibility and Screen Recording granted to the worker / Xcode Helper.app (explicit user consent).',
    limitations: Object.freeze([
      'Requires macOS 10.15+, Xcode 14+, and xcode-select configured to full Xcode.',
      'Launches applications by bundle identifier rather than arbitrary binary path.',
      'XCTest may truncate long element attribute values (>512 chars on some macOS/XCTest builds).',
      'Screen Recording permission is required for screenshots on modern macOS.',
    ]),
  }),
  linux: Object.freeze({
    driverKey: 'linux',
    automationName: 'Linux',
    platformName: 'Linux',
    maturity: 'emerging_official',
    pinnedVersion: APPIUM_PROVISIONING_MANIFEST.drivers.linux.version,
    installCommand: 'appium driver install --source=npm @itsmeaj/appium-linux-driver@0.0.55',
    requiresHost: Object.freeze(['linux']),
    permissionModel:
      'Logged-in desktop session with DBus AT-SPI2 accessibility bus and DISPLAY/WAYLAND_DISPLAY access.',
    limitations: Object.freeze([
      'Less mature than UiAutomator2, XCUITest, and Mac2; toolkit coverage varies across GTK, Qt, and Electron.',
      'Custom canvas/OpenGL/game UIs expose empty or sparse AT-SPI2 trees.',
      'Wayland compositors restrict global synthetic input and screenshots differently than X11.',
      'Headless Linux servers require a compositor or virtual framebuffer (e.g., Xvfb) for native UI automation.',
    ]),
  }),
});

export const AUTOMATION_OPERATIONS = Object.freeze([
  'discover_targets', 'driver_inventory',
  'discover_apps', 'launch_app', 'terminate_app', 'create_session', 'terminate_session',
  'inspect_ui', 'find_elements', 'click_element', 'input_text', 'scroll', 'swipe',
  'wait_for', 'screenshot', 'read_properties', 'handle_dialog', 'navigate', 'permission_status',
]);

export const SELECTOR_STRATEGIES = Object.freeze([
  'id', 'accessibility_id', 'text', 'text_contains', 'role', 'class_name', 'xpath', 'predicate',
]);

export const NAVIGATION_ACTIONS = Object.freeze([
  'back', 'home', 'recents', 'notifications', 'quick_settings',
]);

export const SCROLL_DIRECTIONS = Object.freeze(['up', 'down', 'left', 'right']);
export const DIALOG_ACTIONS = Object.freeze(['accept', 'dismiss', 'get_text']);

export const AUTOMATION_ERROR_CODES = Object.freeze([
  'INVALID_REQUEST', 'UNSUPPORTED_PLATFORM', 'DRIVER_NOT_INSTALLED', 'DRIVER_INCOMPATIBLE',
  'TARGET_UNAVAILABLE', 'DEVICE_NOT_FOUND', 'SERVER_UNAVAILABLE',
  'SESSION_NOT_FOUND', 'SESSION_EXPIRED', 'SESSION_OWNERSHIP_DENIED', 'SESSION_BUSY',
  'PERMISSION_DENIED', 'USER_ACTION_REQUIRED', 'ELEMENT_NOT_FOUND', 'ATTRIBUTE_UNSUPPORTED',
  'TIMEOUT', 'SECURITY_VIOLATION', 'APP_NOT_FOUND', 'OPERATION_UNSUPPORTED', 'DRIVER_ERROR',
]);

const FORBIDDEN_URL_SCHEMES = [
  'javascript:', 'file:', 'content:', 'data:', 'intent:', 'vbscript:', 'blob:', 'about:',
];

const IDEMPOTENCY_KEY_RE = /^[a-zA-Z0-9._:-]{1,120}$/;
const OWNER_ID_RE = /^[a-zA-Z0-9._:@/-]{1,128}$/;

export class AutomationError extends Error {
  constructor(code, message, details = {}) {
    super(message);
    this.name = 'AutomationError';
    this.code = AUTOMATION_ERROR_CODES.includes(code) ? code : 'DRIVER_ERROR';
    this.details = details;
    this.retryable = details.retryable ?? ['SERVER_UNAVAILABLE', 'SESSION_BUSY', 'TIMEOUT'].includes(this.code);
  }
  toJSON() {
    return {
      ok: false,
      error: {
        code: this.code,
        message: this.message,
        retryable: this.retryable,
        details: this.details,
      },
    };
  }
}

export function normalizePermissionResult(raw = {}) {
  const rawState = String(raw.state || '').trim().toLowerCase();
  let state;
  if (PERMISSION_STATES.includes(rawState)) {
    state = rawState;
  } else if (raw.granted === true && raw.source && raw.source !== 'default_unprobed') {
    state = 'granted';
  } else if (raw.granted === false) {
    state = 'denied';
  } else {
    state = 'unverified';
  }
  return {
    state,
    granted: state === 'granted',
    source: String(raw.source || 'unprobed'),
    checks: Array.isArray(raw.checks) ? raw.checks : [],
    missingRequirements: Array.isArray(raw.missingRequirements) ? raw.missingRequirements : [],
    remediation: raw.remediation ? String(raw.remediation) : null,
    ...(raw.device ? { device: raw.device } : {}),
    ...(raw.reason ? { reason: String(raw.reason) } : {}),
  };
}

export function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

export function isLoopbackHost(hostname) {
  const h = String(hostname || '').trim().toLowerCase();
  return h === '127.0.0.1' || h === 'localhost' || h === '::1' || h === '[::1]';
}

export function validateAppiumEndpointUrl(rawUrl) {
  let parsed;
  try { parsed = new URL(String(rawUrl || '')); } catch {
    throw new AutomationError('SECURITY_VIOLATION', `Invalid Appium server URL: "${rawUrl}"`);
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new AutomationError('SECURITY_VIOLATION', `Appium endpoint must use http or https (got ${parsed.protocol})`);
  }
  if (!isLoopbackHost(parsed.hostname) && parsed.protocol !== 'https:') {
    throw new AutomationError(
      'SECURITY_VIOLATION',
      `Refusing non-loopback plaintext Appium endpoint "${parsed.origin}". Bind Appium to 127.0.0.1/localhost or use authenticated HTTPS.`,
      { hostname: parsed.hostname }
    );
  }
  return parsed.toString().replace(/\/+$/, '');
}

export function validateNavigationUrl(rawUrl) {
  const trimmed = String(rawUrl || '').trim();
  if (!trimmed || trimmed.length > 2048 || /[\u0000-\u001F\u007F\s]/.test(trimmed)) {
    throw new AutomationError('SECURITY_VIOLATION', 'URL must be a non-empty HTTPS URL without whitespace or control chars');
  }
  const lower = trimmed.toLowerCase();
  for (const scheme of FORBIDDEN_URL_SCHEMES) {
    if (lower.startsWith(scheme)) throw new AutomationError('SECURITY_VIOLATION', `Rejected unsafe URL scheme "${scheme}"`);
  }
  let parsed;
  try { parsed = new URL(trimmed); } catch { throw new AutomationError('INVALID_REQUEST', 'Malformed URL'); }
  if (parsed.protocol !== 'https:') {
    throw new AutomationError('SECURITY_VIOLATION', `Only HTTPS URLs are permitted (got "${parsed.protocol}")`);
  }
  return parsed.toString();
}

export function validateSelector(selector) {
  if (!isPlainObject(selector)) throw new AutomationError('INVALID_REQUEST', 'selector must be an object { strategy, value }');
  const strategy = String(selector.strategy || '').trim();
  const value = typeof selector.value === 'string' ? selector.value.trim() : '';
  if (!SELECTOR_STRATEGIES.includes(strategy)) {
    throw new AutomationError('INVALID_REQUEST', `Unsupported selector strategy "${strategy}". Allowed: ${SELECTOR_STRATEGIES.join(', ')}`);
  }
  if (!value || value.length > 512) throw new AutomationError('INVALID_REQUEST', 'selector.value must be a non-empty string (max 512 chars)');
  return { strategy, value };
}

export function validateAutomationRequest(raw) {
  if (!isPlainObject(raw)) throw new AutomationError('INVALID_REQUEST', 'Automation request must be a JSON object');
  const operation = String(raw.operation || '').trim();
  if (!AUTOMATION_OPERATIONS.includes(operation)) {
    throw new AutomationError('INVALID_REQUEST', `Unsupported operation "${operation}". Allowed: ${AUTOMATION_OPERATIONS.join(', ')}`);
  }
  const ownerId = String(raw.ownerId || '').trim();
  if (!OWNER_ID_RE.test(ownerId)) throw new AutomationError('INVALID_REQUEST', 'ownerId is required to enforce session isolation');
  const platform = raw.platform ? String(raw.platform).trim().toLowerCase() : null;
  if (platform && !AUTOMATION_PLATFORMS.includes(platform)) {
    throw new AutomationError('UNSUPPORTED_PLATFORM', `Unsupported platform "${platform}". Allowed: ${AUTOMATION_PLATFORMS.join(', ')}`);
  }
  let idempotencyKey = null;
  if (raw.idempotencyKey !== undefined && raw.idempotencyKey !== null && String(raw.idempotencyKey).trim() !== '') {
    idempotencyKey = String(raw.idempotencyKey).trim();
    if (!IDEMPOTENCY_KEY_RE.test(idempotencyKey)) throw new AutomationError('INVALID_REQUEST', 'idempotencyKey must match ^[a-zA-Z0-9._:-]{1,120}$');
  }
  const timeoutMs = raw.timeoutMs === undefined || raw.timeoutMs === null ? 15000 : Number(raw.timeoutMs);
  if (!Number.isInteger(timeoutMs) || timeoutMs < 250 || timeoutMs > 120000) {
    throw new AutomationError('INVALID_REQUEST', 'timeoutMs must be an integer between 250 and 120000');
  }
  return {
    operation,
    ownerId,
    platform,
    sessionId: raw.sessionId ? String(raw.sessionId).trim() : null,
    idempotencyKey,
    timeoutMs,
    args: isPlainObject(raw.args) ? { ...raw.args } : {},
  };
}
