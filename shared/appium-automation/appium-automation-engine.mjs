/**
 * Unified Appium Automation Engine for ATAX Remote.
 *
 * Exposes a single generic, application-agnostic execute(request) interface covering:
 *   discover_targets, driver_inventory, discover_apps, launch_app, terminate_app,
 *   create_session, terminate_session, inspect_ui, find_elements, click_element,
 *   input_text, scroll, swipe, wait_for, screenshot, read_properties, handle_dialog,
 *   navigate, permission_status.
 *
 * Key invariants:
 *  - Never reports `granted: true` for permissions without a real platform probe.
 *  - Uses actual viewport dimensions from WebDriver `/window/rect` (never hardcoded 1000px) for scroll/swipe.
 *  - `wait_for` retries ONLY element-not-found / transient poll errors, never swallowing server/driver failures.
 *  - `read_properties` distinguishes unsupported attributes from driver/server/session failures.
 *  - Supports host-vs-target decoupling (`discover_targets`, `driver_inventory`, `deviceId`).
 */

import {
  AUTOMATION_DRIVERS,
  AutomationError,
  DIALOG_ACTIONS,
  NAVIGATION_ACTIONS,
  SCROLL_DIRECTIONS,
  normalizePermissionResult,
  validateAutomationRequest,
  validateNavigationUrl,
  validateSelector,
} from './appium-automation-contracts.mjs';
import { createDriverAdapter } from './driver-adapters.mjs';
import { AppiumSessionManager } from './appium-session-manager.mjs';

export class AppiumAutomationEngine {
  constructor({
    endpointUrl,
    headers = {},
    sessionOptions = {},
    appDiscoverer = null,
    targetDiscoverer = null,
    permissionChecker = null,
    driverInventoryProvider = null,
    fetchFn = fetch,
  } = {}) {
    if (!endpointUrl) {
      throw new AutomationError('INVALID_REQUEST', 'endpointUrl is required');
    }
    this.endpointUrl = String(endpointUrl).replace(/\/+$/, '');
    this.headers = { 'content-type': 'application/json', ...headers };
    this.appDiscoverer = appDiscoverer;
    this.targetDiscoverer = targetDiscoverer;
    this.permissionChecker = permissionChecker;
    this.driverInventoryProvider = driverInventoryProvider;
    this.fetchFn = fetchFn;
    this.sessions = new AppiumSessionManager({
      ...sessionOptions,
      onTerminate: async (record) => {
        try {
          await this._wd('DELETE', `/session/${record.appiumSessionId}`, undefined, 5000);
        } catch {
          // Best-effort remote cleanup during expiration/failure
        }
      },
    });
  }

  async _wd(method, path, body = undefined, timeoutMs = 15000) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await this.fetchFn(`${this.endpointUrl}${path}`, {
        method,
        headers: this.headers,
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: controller.signal,
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok || json?.value?.error) {
        const msg = json?.value?.message || json?.value?.error || `WebDriver HTTP ${res.status}`;
        const err = new Error(msg);
        err.httpStatus = res.status;
        err.wdError = json?.value?.error || null;
        throw err;
      }
      return json.value;
    } finally {
      clearTimeout(timer);
    }
  }

  async execute(rawRequest) {
    const req = validateAutomationRequest(rawRequest);
    if (req.idempotencyKey) {
      const cached = this.sessions.getIdempotent(req.ownerId, req.idempotencyKey);
      if (cached) return { ...cached, replayed: true };
    }

    const result = await this._dispatch(req);
    if (req.idempotencyKey) {
      this.sessions.storeIdempotent(req.ownerId, req.idempotencyKey, result);
    }
    return result;
  }

  async _dispatch(req) {
    switch (req.operation) {
      case 'driver_inventory':
        return this._driverInventory(req);
      case 'discover_targets':
        return this._discoverTargets(req);
      case 'permission_status':
        return this._permissionStatus(req);
      case 'discover_apps':
        return this._discoverApps(req);
      case 'create_session':
        return this._createSession(req);
      case 'terminate_session':
        return {
          ok: true,
          operation: 'terminate_session',
          ...(await this.sessions.terminate(req.sessionId, req.ownerId, req.args.reason || 'requested')),
        };
      default:
        return this._executeInSession(req);
    }
  }

  async _driverInventory() {
    if (typeof this.driverInventoryProvider !== 'function') {
      return {
        ok: true,
        operation: 'driver_inventory',
        verified: false,
        drivers: {},
        reason: 'No driver inventory provider configured on this engine instance.',
      };
    }
    const inventory = await this.driverInventoryProvider();
    return {
      ok: true,
      operation: 'driver_inventory',
      verified: true,
      ...inventory,
    };
  }

  async _discoverTargets(req) {
    if (typeof this.targetDiscoverer !== 'function') {
      throw new AutomationError(
        'OPERATION_UNSUPPORTED',
        'No target discoverer is configured on this engine instance.'
      );
    }
    const targets = await this.targetDiscoverer(req.platform || null);
    return {
      ok: true,
      operation: 'discover_targets',
      platform: req.platform || 'all',
      count: Array.isArray(targets) ? targets.length : 0,
      targets: Array.isArray(targets) ? targets : [],
    };
  }

  async _permissionStatus(req) {
    if (!req.platform) {
      throw new AutomationError('INVALID_REQUEST', 'platform is required for permission_status');
    }
    const driver = AUTOMATION_DRIVERS[req.platform];
    const deviceId = req.args.deviceId ? String(req.args.deviceId).trim() : null;
    const rawProbe = this.permissionChecker
      ? await this.permissionChecker(req.platform, { deviceId })
      : {
          state: 'unverified',
          granted: false,
          source: 'no_permission_checker',
          reason: 'No platform permission checker is configured; permissions cannot be verified.',
          missingRequirements: [driver.permissionModel],
        };
    const normalized = normalizePermissionResult(rawProbe);
    return {
      ok: true,
      operation: 'permission_status',
      platform: req.platform,
      driver: driver.driverKey,
      maturity: driver.maturity,
      permissionModel: driver.permissionModel,
      ...normalized,
    };
  }

  async _discoverApps(req) {
    if (!req.platform) {
      throw new AutomationError('INVALID_REQUEST', 'platform is required for discover_apps');
    }
    const adapter = createDriverAdapter(req.platform);
    const query = String(req.args.query || '').trim().toLowerCase();
    const limit = Math.min(200, Math.max(1, Number(req.args.limit || 50)));
    const deviceId = req.args.deviceId ? String(req.args.deviceId).trim() : null;

    let rawResult;
    if (this.appDiscoverer) {
      rawResult = await this.appDiscoverer(req.platform, { query, limit, deviceId });
    } else {
      rawResult = await this._wd(
        'GET',
        `/atax/apps?platform=${encodeURIComponent(req.platform)}${deviceId ? `&deviceId=${encodeURIComponent(deviceId)}` : ''}`,
        undefined,
        req.timeoutMs
      );
    }

    const rawApps = Array.isArray(rawResult) ? rawResult : Array.isArray(rawResult?.apps) ? rawResult.apps : [];
    const device = !Array.isArray(rawResult) && rawResult?.device ? rawResult.device : null;
    const platformLimitation = !Array.isArray(rawResult) && rawResult?.platformLimitation ? rawResult.platformLimitation : null;

    const normalized = rawApps
      .map((a) => adapter.normalizeAppRecord(a))
      .filter((a) => !query || a.name.toLowerCase().includes(query) || a.appId.toLowerCase().includes(query))
      .slice(0, limit);

    return {
      ok: true,
      operation: 'discover_apps',
      platform: req.platform,
      ...(device ? { device } : {}),
      ...(platformLimitation ? { platformLimitation } : {}),
      count: normalized.length,
      apps: normalized,
    };
  }

  async _createSession(req) {
    if (!req.platform) {
      throw new AutomationError('INVALID_REQUEST', 'platform is required for create_session');
    }
    if (typeof this.driverInventoryProvider === 'function') {
      const inv = await this.driverInventoryProvider();
      const entry = inv?.drivers?.[req.platform];
      if (!entry) {
        throw new AutomationError(
          'TARGET_UNAVAILABLE',
          `Host "${inv?.hostPlatform || 'unknown'}" cannot drive target platform "${req.platform}".`,
          { hostPlatform: inv?.hostPlatform, targetPlatform: req.platform }
        );
      }
      if (!entry.installed) {
        throw new AutomationError(
          'DRIVER_NOT_INSTALLED',
          `Driver "${entry.driverKey}" for target "${req.platform}" is not installed.`,
          { targetPlatform: req.platform, driverKey: entry.driverKey }
        );
      }
      if (entry.compatible === false) {
        throw new AutomationError(
          'DRIVER_INCOMPATIBLE',
          (entry.compatibilityWarnings || []).join('; ') || `Driver "${entry.driverKey}" is incompatible.`,
          { targetPlatform: req.platform, driverKey: entry.driverKey }
        );
      }
    }

    const adapter = createDriverAdapter(req.platform);
    const appId = req.args.appId ? String(req.args.appId).trim() : null;
    const deviceId = req.args.deviceId ? String(req.args.deviceId).trim() : null;

    if (req.args.reuse !== false) {
      const existing = this.sessions.findReusable({ ownerId: req.ownerId, platform: req.platform, appId, deviceId });
      if (existing) {
        this.sessions.touch(existing.sessionId);
        return { ok: true, operation: 'create_session', reused: true, session: existing };
      }
    }

    const caps = adapter.buildCapabilities({
      appId,
      deviceName: req.args.deviceName,
      udid: deviceId,
      platformVersion: req.args.platformVersion,
      automationName: req.args.automationName,
      newCommandTimeoutSeconds: req.args.newCommandTimeoutSeconds,
      showServerLogs: req.args.showServerLogs,
      serverStartupTimeout: req.args.serverStartupTimeout,
      prerun: req.args.prerun,
      display: req.args.display,
      appArgs: req.args.appArgs,
      appActivity: req.args.appActivity,
      noReset: req.args.noReset,
      skipDeviceInitialization: req.args.skipDeviceInitialization,
      uiautomator2ServerInstallTimeout: req.args.uiautomator2ServerInstallTimeout,
      systemPort: req.args.systemPort,
      wdaLocalPort: req.args.wdaLocalPort,
      xcodeOrgId: req.args.xcodeOrgId,
      xcodeSigningId: req.args.xcodeSigningId,
      updatedWDABundleId: req.args.updatedWDABundleId,
      showXcodeLog: req.args.showXcodeLog,
      linuxBackend: req.args.linuxBackend,
    });

    try {
      const created = await this._wd('POST', '/session', { capabilities: { alwaysMatch: caps } }, req.timeoutMs);
      const appiumSessionId = created?.sessionId;
      if (!appiumSessionId) {
        throw new AutomationError('DRIVER_ERROR', 'Appium did not return a sessionId');
      }
      const session = this.sessions.register({
        ownerId: req.ownerId,
        platform: req.platform,
        appiumSessionId,
        appId,
        deviceId,
        capabilities: created.capabilities || caps,
      });
      return { ok: true, operation: 'create_session', reused: false, session };
    } catch (err) {
      throw adapter.mapError(err);
    }
  }

  async _executeInSession(req) {
    if (!req.sessionId) {
      throw new AutomationError('INVALID_REQUEST', `sessionId is required for "${req.operation}"`);
    }
    const session = this.sessions.getOwned(req.sessionId, req.ownerId);
    const adapter = createDriverAdapter(session.platform);

    return this.sessions.withSessionLock(session.sessionId, async () => {
      try {
        const res = await this._runOperation(req, session, adapter);
        this.sessions.touch(session.sessionId);
        return res;
      } catch (err) {
        const mapped = adapter.mapError(err);
        if (mapped.code === 'SESSION_EXPIRED') {
          await this.sessions.terminate(session.sessionId, req.ownerId, 'expired').catch(() => {});
        }
        throw mapped;
      }
    });
  }

  async _findElement(appiumSessionId, adapter, selector, timeoutMs) {
    const translated = adapter.translateSelector(validateSelector(selector));
    const el = await this._wd('POST', `/session/${appiumSessionId}/element`, translated, timeoutMs);
    const elementId = el?.ELEMENT || el?.['element-6066-11e4-a52e-4f735466cecf'];
    if (!elementId) {
      throw new AutomationError('ELEMENT_NOT_FOUND', `Element not found for ${selector.strategy}=${selector.value}`);
    }
    return elementId;
  }

  /**
   * Resolves the real viewport dimensions for the active session via W3C `/window/rect`
   * (with fallback to `/window/size`) rather than multiplying by a hardcoded constant.
   */
  async _resolveViewport(session, args, timeoutMs) {
    if (args?.viewport && Number(args.viewport.width) > 0 && Number(args.viewport.height) > 0) {
      return {
        width: Math.round(Number(args.viewport.width)),
        height: Math.round(Number(args.viewport.height)),
        source: 'request_arg',
      };
    }
    const sid = session.appiumSessionId;
    try {
      const rect = await this._wd('GET', `/session/${sid}/window/rect`, undefined, Math.min(timeoutMs, 5000));
      if (Number(rect?.width) > 0 && Number(rect?.height) > 0) {
        const vp = { width: Math.round(Number(rect.width)), height: Math.round(Number(rect.height)), source: 'window_rect' };
        session._viewport = vp;
        return vp;
      }
    } catch {
      // Fall back to legacy /window/size
    }
    try {
      const size = await this._wd('GET', `/session/${sid}/window/size`, undefined, Math.min(timeoutMs, 5000));
      if (Number(size?.width) > 0 && Number(size?.height) > 0) {
        const vp = { width: Math.round(Number(size.width)), height: Math.round(Number(size.height)), source: 'window_size' };
        session._viewport = vp;
        return vp;
      }
    } catch {
      // Fall back to cached viewport if available
    }
    if (session._viewport) return session._viewport;
    throw new AutomationError(
      'DRIVER_ERROR',
      'Unable to determine session viewport dimensions from /window/rect or /window/size.'
    );
  }

  _scaleToViewport(normX, normY, viewport) {
    const x = Math.min(viewport.width - 1, Math.max(0, Math.round(normX * viewport.width)));
    const y = Math.min(viewport.height - 1, Math.max(0, Math.round(normY * viewport.height)));
    return { x, y };
  }

  async _runOperation(req, session, adapter) {
    const sid = session.appiumSessionId;
    const t = req.timeoutMs;

    switch (req.operation) {
      case 'launch_app': {
        if (req.args.url) {
          const url = validateNavigationUrl(req.args.url);
          await this._wd('POST', `/session/${sid}/url`, { url }, t);
          return { ok: true, operation: 'launch_app', sessionId: session.sessionId, url };
        }
        const appId = String(req.args.appId || '').trim();
        if (!appId) throw new AutomationError('INVALID_REQUEST', 'launch_app requires args.appId or args.url');
        await this._wd('POST', `/session/${sid}/execute/sync`, adapter.buildLaunchScript(appId), t);
        return { ok: true, operation: 'launch_app', sessionId: session.sessionId, appId };
      }

      case 'terminate_app': {
        const appId = String(req.args.appId || session.appId || '').trim();
        if (!appId) throw new AutomationError('INVALID_REQUEST', 'terminate_app requires args.appId');
        await this._wd('POST', `/session/${sid}/execute/sync`, adapter.buildTerminateScript(appId), t);
        return { ok: true, operation: 'terminate_app', sessionId: session.sessionId, appId };
      }

      case 'inspect_ui': {
        const source = await this._wd('GET', `/session/${sid}/source`, undefined, t);
        return { ok: true, operation: 'inspect_ui', sessionId: session.sessionId, platform: session.platform, source };
      }

      case 'find_elements': {
        const translated = adapter.translateSelector(validateSelector(req.args.selector));
        const list = await this._wd('POST', `/session/${sid}/elements`, translated, t);
        const ids = (Array.isArray(list) ? list : [])
          .map((e) => e?.ELEMENT || e?.['element-6066-11e4-a52e-4f735466cecf'])
          .filter(Boolean);
        return { ok: true, operation: 'find_elements', sessionId: session.sessionId, count: ids.length, elementIds: ids };
      }

      case 'click_element': {
        const elementId = req.args.elementId || await this._findElement(sid, adapter, req.args.selector, t);
        await this._wd('POST', `/session/${sid}/element/${elementId}/click`, {}, t);
        return { ok: true, operation: 'click_element', sessionId: session.sessionId, elementId };
      }

      case 'input_text': {
        if (typeof req.args.text !== 'string' || req.args.text.length > 4000) {
          throw new AutomationError('INVALID_REQUEST', 'input_text requires args.text string (max 4000 chars)');
        }
        const elementId = req.args.elementId || await this._findElement(sid, adapter, req.args.selector, t);
        if (req.args.clearExisting) {
          await this._wd('POST', `/session/${sid}/element/${elementId}/clear`, {}, t);
        }
        await this._wd('POST', `/session/${sid}/element/${elementId}/value`, {
          text: req.args.text,
          value: Array.from(req.args.text),
        }, t);
        return { ok: true, operation: 'input_text', sessionId: session.sessionId, elementId, length: req.args.text.length };
      }

      case 'scroll': {
        const direction = String(req.args.direction || 'down').toLowerCase();
        if (!SCROLL_DIRECTIONS.includes(direction)) {
          throw new AutomationError('INVALID_REQUEST', `scroll direction must be one of ${SCROLL_DIRECTIONS.join(', ')}`);
        }
        const viewport = await this._resolveViewport(session, req.args, t);
        const coords = adapter.buildScrollPayload({ direction, distance: Number(req.args.distance || 0.6) });
        const start = this._scaleToViewport(coords.startX, coords.startY, viewport);
        const end = this._scaleToViewport(coords.endX, coords.endY, viewport);
        const pointerType = (session.platform === 'macos' || session.platform === 'linux') ? 'mouse' : 'touch';

        await this._wd('POST', `/session/${sid}/actions`, {
          actions: [{
            type: 'pointer',
            id: 'pointer1',
            parameters: { pointerType },
            actions: [
              { type: 'pointerMove', duration: 0, x: start.x, y: start.y },
              { type: 'pointerDown', button: 0 },
              { type: 'pointerMove', duration: 300, x: end.x, y: end.y },
              { type: 'pointerUp', button: 0 },
            ],
          }],
        }, t);
        return { ok: true, operation: 'scroll', sessionId: session.sessionId, direction, viewport, start, end };
      }

      case 'swipe': {
        const { startX, startY, endX, endY, durationMs = 300 } = req.args;
        const nums = [startX, startY, endX, endY].map(Number);
        if (nums.some((n) => !Number.isFinite(n) || n < 0 || n > 1)) {
          throw new AutomationError('INVALID_REQUEST', 'swipe requires normalized startX, startY, endX, endY in [0, 1]');
        }
        const viewport = await this._resolveViewport(session, req.args, t);
        const start = this._scaleToViewport(nums[0], nums[1], viewport);
        const end = this._scaleToViewport(nums[2], nums[3], viewport);
        const pointerType = (session.platform === 'macos' || session.platform === 'linux') ? 'mouse' : 'touch';

        await this._wd('POST', `/session/${sid}/actions`, {
          actions: [{
            type: 'pointer',
            id: 'pointer1',
            parameters: { pointerType },
            actions: [
              { type: 'pointerMove', duration: 0, x: start.x, y: start.y },
              { type: 'pointerDown', button: 0 },
              { type: 'pointerMove', duration: Number(durationMs) || 300, x: end.x, y: end.y },
              { type: 'pointerUp', button: 0 },
            ],
          }],
        }, t);
        return { ok: true, operation: 'swipe', sessionId: session.sessionId, viewport, start, end };
      }

      case 'wait_for': {
        const selector = validateSelector(req.args.selector);
        const waitTimeoutMs = Math.min(30000, Math.max(250, Number(req.args.waitTimeoutMs || 5000)));
        const pollIntervalMs = Math.min(2000, Math.max(50, Number(req.args.pollIntervalMs || 250)));
        const deadline = Date.now() + waitTimeoutMs;

        while (Date.now() < deadline) {
          try {
            const elementId = await this._findElement(sid, adapter, selector, Math.min(t, pollIntervalMs + 1000));
            return { ok: true, operation: 'wait_for', sessionId: session.sessionId, found: true, elementId };
          } catch (err) {
            const mapped = adapter.mapError(err);
            // ONLY retry element-not-found or transient poll timeouts; propagate genuine driver/server/session errors immediately.
            const isRetryableWaitError = mapped.code === 'ELEMENT_NOT_FOUND' || mapped.code === 'TIMEOUT';
            if (!isRetryableWaitError) {
              throw mapped;
            }
          }
          const remaining = deadline - Date.now();
          if (remaining <= 0) break;
          await new Promise((r) => setTimeout(r, Math.min(pollIntervalMs, remaining)));
        }
        throw new AutomationError('TIMEOUT', `Timed out waiting for ${selector.strategy}=${selector.value}`, {
          selector,
          waitTimeoutMs,
          retryable: true,
        });
      }

      case 'screenshot': {
        const base64 = await this._wd('GET', `/session/${sid}/screenshot`, undefined, t);
        return { ok: true, operation: 'screenshot', sessionId: session.sessionId, format: 'png', base64 };
      }

      case 'read_properties': {
        const elementId = req.args.elementId || await this._findElement(sid, adapter, req.args.selector, t);
        const attributes = Array.isArray(req.args.attributes) && req.args.attributes.length > 0
          ? req.args.attributes
          : ['text', 'label', 'enabled', 'displayed'];
        const properties = {};
        const unsupportedAttributes = [];

        for (const attr of attributes) {
          try {
            if (attr === 'text') {
              properties.text = await this._wd('GET', `/session/${sid}/element/${elementId}/text`, undefined, t);
            } else {
              properties[attr] = await this._wd(
                'GET',
                `/session/${sid}/element/${elementId}/attribute/${encodeURIComponent(attr)}`,
                undefined,
                t
              );
            }
          } catch (err) {
            const mapped = adapter.mapError(err);
            if (mapped.code === 'ATTRIBUTE_UNSUPPORTED') {
              properties[attr] = null;
              unsupportedAttributes.push(attr);
            } else {
              throw mapped;
            }
          }
        }
        return {
          ok: true,
          operation: 'read_properties',
          sessionId: session.sessionId,
          elementId,
          properties,
          ...(unsupportedAttributes.length > 0 ? { unsupportedAttributes } : {}),
        };
      }

      case 'handle_dialog': {
        const action = String(req.args.action || '').toLowerCase();
        if (!DIALOG_ACTIONS.includes(action)) {
          throw new AutomationError('INVALID_REQUEST', `handle_dialog action must be one of ${DIALOG_ACTIONS.join(', ')}`);
        }
        if (action === 'get_text') {
          const text = await this._wd('GET', `/session/${sid}/alert/text`, undefined, t);
          return { ok: true, operation: 'handle_dialog', sessionId: session.sessionId, text };
        }
        await this._wd('POST', `/session/${sid}/alert/${action}`, {}, t);
        return { ok: true, operation: 'handle_dialog', sessionId: session.sessionId, action };
      }

      case 'navigate': {
        const action = String(req.args.action || '').toLowerCase();
        if (!NAVIGATION_ACTIONS.includes(action)) {
          throw new AutomationError('INVALID_REQUEST', `navigate action must be one of ${NAVIGATION_ACTIONS.join(', ')}`);
        }
        await this._wd('POST', `/session/${sid}/execute/sync`, adapter.buildNavigateCommand(action), t);
        return { ok: true, operation: 'navigate', sessionId: session.sessionId, action };
      }

      default:
        throw new AutomationError('INVALID_REQUEST', `Unhandled operation "${req.operation}"`);
    }
  }

  async shutdown(reason = 'engine_shutdown') {
    return this.sessions.shutdown(reason);
  }
}
