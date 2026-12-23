/**
 * Canonical Unified Appium Automation Contracts for ATAX Remote.
 *
 * Execution topology:
 *   Techne -> ATAX MCP -> ATAX Remote -> Local Appium Server (127.0.0.1) -> Platform Driver -> OS
 */

export const AUTOMATION_PLATFORMS = Object.freeze(['android', 'ios', 'macos', 'linux']);

export const AUTOMATION_DRIVERS = Object.freeze({
  android: Object.freeze({
    driverKey: 'uiautomator2',
    automationName: 'UiAutomator2',
    platformName: 'Android',
    maturity: 'ga_official',
    installCommand: 'appium driver install uiautomator2',
    requiresHost: ['android', 'macos', 'linux', 'windows'],
    permissionModel: 'USB/Wireless ADB debugging authorization + user consent; optional AccessibilityService fallback during migration.',
    limitations: [
      'Requires ADB device authorization accepted interactively by the device owner.',
      'Background Activity launches on Android 10+ may require user action via notification.',
      'FLAG_SECURE windows return blank/blocked screenshots by OS policy.',
    ],
  }),
  ios: Object.freeze({
    driverKey: 'xcuitest',
    automationName: 'XCUITest',
    platformName: 'iOS',
    maturity: 'ga_official',
    installCommand: 'appium driver install xcuitest',
    requiresHost: ['macos'],
    permissionModel: 'Developer Mode ON, Enable UI Automation ON, Trust This Computer, and valid provisioning profile for physical devices.',
    limitations: [
      'Requires macOS host with Xcode.',
      'Physical devices require signed WebDriverAgentRunner provisioning profile and passcode/Touch ID handling.',
      'iOS 15+ displays "Automation Running" overlay during active sessions (not shown in screenshots).',
      'No public XCTest API for toggling Wi-Fi or cellular radio on real devices.',
    ],
  }),
  macos: Object.freeze({
    driverKey: 'mac2',
    automationName: 'Mac2',
    platformName: 'Mac',
    maturity: 'ga_official',
    installCommand: 'appium driver install mac2',
    requiresHost: ['macos'],
    permissionModel: 'macOS Privacy & Security -> Accessibility granted to Xcode Helper.app (explicit user consent).',
    limitations: [
      'Requires macOS 10.15+, Xcode 12+, and xcode-select configured to full Xcode.',
      'Launches applications by bundle identifier rather than arbitrary binary path.',
      'XCTest may truncate long element attribute values (>512 chars on some macOS/XCTest builds).',
      'Screen Recording permission is required for screenshots on modern macOS.',
    ],
  }),
  linux: Object.freeze({
    driverKey: 'linux',
    automationName: 'Linux',
    platformName: 'Linux',
    maturity: 'emerging_official',
    installCommand: 'appium driver install linux',
    requiresHost: ['linux'],
    permissionModel: 'Logged-in desktop session with DBus AT-SPI2 accessibility bus and DISPLAY/WAYLAND_DISPLAY access.',
    limitations: [
      'Less mature than UiAutomator2, XCUITest, and Mac2; toolkit coverage varies across GTK, Qt, and Electron.',
      'Custom canvas/OpenGL/game UIs expose empty or sparse AT-SPI2 trees.',
      'Wayland compositors restrict global synthetic input and screenshots differently than X11.',
      'Headless Linux servers require a compositor or virtual framebuffer (e.g., Xvfb) for native UI automation.',
    ],
  }),
});

export const AUTOMATION_OPERATIONS = Object.freeze([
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
  'INVALID_REQUEST', 'UNSUPPORTED_PLATFORM', 'DRIVER_NOT_INSTALLED', 'SERVER_UNAVAILABLE',
  'SESSION_NOT_FOUND', 'SESSION_EXPIRED', 'SESSION_OWNERSHIP_DENIED', 'SESSION_BUSY',
  'PERMISSION_DENIED', 'USER_ACTION_REQUIRED', 'ELEMENT_NOT_FOUND', 'TIMEOUT',
  'SECURITY_VIOLATION', 'APP_NOT_FOUND', 'OPERATION_UNSUPPORTED', 'DRIVER_ERROR',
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
    return { ok: false, error: { code: this.code, message: this.message, retryable: this.retryable, details: this.details } };
  }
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
    throw new AutomationError('SECURITY_VIOLATION', `Refusing non-loopback plaintext Appium endpoint "${parsed.origin}". Bind Appium to 127.0.0.1/localhost or use authenticated HTTPS.`, { hostname: parsed.hostname });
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
