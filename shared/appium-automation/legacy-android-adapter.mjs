/**
 * Temporary Compatibility Adapter: Legacy Android AccessibilityService Actions -> Unified Appium API.
 *
 * Maps the 12 existing ANDROID_AUTOMATION_ACTIONS from shared/atax-remote-contracts.mjs
 * onto AppiumAutomationEngine requests without breaking existing Techne workflows.
 *
 * MIGRATION & REMOVAL PLAN:
 *   Phase 1 (Current): Legacy callers route through this adapter to Appium UiAutomator2.
 *   Phase 2: Migrate ATAX MCP tools (atax_compute_remote_android_accessibility_command)
 *            to emit unified Appium operations directly.
 *   Phase 3: Mark legacy actions deprecated with telemetry warnings for 30 days.
 *   Phase 4: Remove this adapter once zero legacy action calls are observed.
 */

import { AutomationError } from './appium-automation-contracts.mjs';

function mapLegacySelector(args = {}) {
  if (args.viewId) return { strategy: 'id', value: args.viewId };
  if (args.contentDescription) return { strategy: 'accessibility_id', value: args.contentDescription };
  if (args.text) return { strategy: 'text', value: args.text };
  if (args.nodeId) return { strategy: 'id', value: args.nodeId };
  return null;
}

export function translateLegacyAndroidCommand(legacyCmd, { ownerId, sessionId = null } = {}) {
  const { action, args = {}, timeoutMs, idempotencyKey } = legacyCmd || {};
  const base = { ownerId, platform: 'android', sessionId, timeoutMs, idempotencyKey };

  switch (action) {
    case 'list_apps':
      return { ...base, operation: 'discover_apps', args: { query: args.query, limit: args.limit } };
    case 'launch_app':
      return { ...base, operation: 'launch_app', args: { appId: args.packageName } };
    case 'open_url':
      return { ...base, operation: 'launch_app', args: { url: args.url } };
    case 'accessibility_status':
      return { ...base, operation: 'permission_status', args: {} };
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
