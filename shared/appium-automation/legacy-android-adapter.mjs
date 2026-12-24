/**
 * Compatibility Adapter: Legacy Android AccessibilityService Actions -> Canonical Appium UiAutomator2 API.
 *
 * Architectural Reconciliation Policy:
 *  - Generic Android UI automation executes through host-side Appium UiAutomator2 (connected via ADB).
 *  - Silent fallback from Appium UiAutomator2 to on-device AtaxAccessibilityService is FORBIDDEN.
 *  - On-device AtaxAccessibilityService remains an explicit, opt-in, owner-authorized fallback only
 *    when no Appium host is connected and the caller explicitly opts in, preserving all security
 *    invariants (AndroidAutomationGuard, blocked security packages, password redaction, confirmation,
 *    command expiry, and audit trail).
 */

import { AutomationError } from './appium-automation-contracts.mjs';

export const LEGACY_ANDROID_MIGRATION_POLICY = Object.freeze({
  canonicalEngine: 'appium_uiautomator2',
  silentFallbackAllowed: false,
  onDeviceAccessibilityScope:
    'Explicit opt-in compatibility mode only when no host-side Appium UiAutomator2 worker is available; ' +
    'must enforce owner authorization, AndroidAutomationGuard allowlist, blocked security packages, ' +
    'password redaction, confirmation prompts, and command expiration.',
});

function mapLegacySelector(args = {}) {
  if (args.viewId) return { strategy: 'id', value: args.viewId };
  if (args.contentDescription) return { strategy: 'accessibility_id', value: args.contentDescription };
  if (args.text) return { strategy: 'text', value: args.text };
  if (args.nodeId) return { strategy: 'id', value: args.nodeId };
  return null;
}

export function translateLegacyAndroidCommand(
  legacyCmd,
  { ownerId, sessionId = null, deviceId = null, allowSilentFallback = false } = {}
) {
  if (allowSilentFallback) {
    throw new AutomationError(
      'SECURITY_VIOLATION',
      'Silent fallback from Appium UiAutomator2 to on-device AccessibilityService is prohibited.'
    );
  }
  const { action, args = {}, timeoutMs, idempotencyKey } = legacyCmd || {};
  const base = {
    ownerId,
    platform: 'android',
    sessionId,
    timeoutMs,
    idempotencyKey,
    executionRoute: LEGACY_ANDROID_MIGRATION_POLICY.canonicalEngine,
  };
  const deviceArgs = deviceId ? { deviceId } : {};

  switch (action) {
    case 'list_apps':
      return { ...base, operation: 'discover_apps', args: { ...deviceArgs, query: args.query, limit: args.limit } };
    case 'launch_app':
      return { ...base, operation: 'launch_app', args: { ...deviceArgs, appId: args.packageName } };
    case 'open_url':
      return { ...base, operation: 'launch_app', args: { ...deviceArgs, url: args.url } };
    case 'accessibility_status':
      return { ...base, operation: 'permission_status', args: { ...deviceArgs } };
    case 'ui_inspect':
      return { ...base, operation: 'inspect_ui', args: {} };
    case 'ui_click': {
      const selector = mapLegacySelector(args);
      if (!selector) throw new AutomationError('INVALID_REQUEST', 'ui_click requires a selector');
      return { ...base, operation: 'click_element', args: { selector } };
    }
    case 'ui_focus': {
      const selector = mapLegacySelector(args);
      if (!selector) throw new AutomationError('INVALID_REQUEST', 'ui_focus requires a selector');
      return { ...base, operation: 'click_element', args: { selector } };
    }
    case 'ui_scroll':
      return { ...base, operation: 'scroll', args: { direction: args.direction || 'down' } };
    case 'ui_swipe':
      return {
        ...base,
        operation: 'swipe',
        args: {
          startX: args.startX ?? 0.5,
          startY: args.startY ?? 0.8,
          endX: args.endX ?? 0.5,
          endY: args.endY ?? 0.2,
          durationMs: args.durationMs ?? 300,
        },
      };
    case 'ui_input_text': {
      const selector = mapLegacySelector(args);
      if (!selector) throw new AutomationError('INVALID_REQUEST', 'ui_input_text requires a selector');
      return {
        ...base,
        operation: 'input_text',
        args: { selector, text: args.inputText, clearExisting: Boolean(args.clearExisting) },
      };
    }
    case 'ui_navigate':
      return { ...base, operation: 'navigate', args: { action: args.navigationAction } };
    case 'ui_wait_for': {
      const selector = mapLegacySelector(args) || { strategy: 'text', value: args.packageName || '' };
      return {
        ...base,
        operation: 'wait_for',
        args: { selector, waitTimeoutMs: args.waitTimeoutMs, pollIntervalMs: args.pollIntervalMs },
      };
    }
    default:
      throw new AutomationError('INVALID_REQUEST', `Unknown legacy Android action "${action}"`);
  }
}
