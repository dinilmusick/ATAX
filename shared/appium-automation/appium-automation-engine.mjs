/**
 * Unified Appium Automation Engine for ATAX Remote.
 *
 * Exposes a single generic, typed execute(request) interface covering:
 *   discover_apps, launch_app, terminate_app, create_session, terminate_session,
 *   inspect_ui, find_elements, click_element, input_text, scroll, swipe,
 *   wait_for, screenshot, read_properties, handle_dialog, navigate, permission_status.
 */

import {
  AUTOMATION_DRIVERS,
  AutomationError,
  DIALOG_ACTIONS,
  NAVIGATION_ACTIONS,
  SCROLL_DIRECTIONS,
  validateAutomationRequest,
  validateNavigationUrl,
  validateSelector,
} from './appium-automation-contracts.mjs';
import { createDriverAdapter } from './driver-adapters.mjs';
import { AppiumSessionManager } from './appium-session-manager.mjs';

export class AppiumAutomationEngine {
  constructor({ endpointUrl, headers = {}, sessionOptions = {}, appDiscoverer = null, permissionChecker = null } = {}) {
    if (!endpointUrl) {
      throw new AutomationError('INVALID_REQUEST', 'endpointUrl is required');
    }
    this.endpointUrl = String(endpointUrl).replace(/\/+$/, '');
    this.headers = { 'content-type': 'application/json', ...headers };
    this.appDiscoverer = appDiscoverer;
    this.permissionChecker = permissionChecker;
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
      const res = await fetch(`${this.endpointUrl}${path}`, {
        method,
        headers: this.headers,
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: controller.signal,
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok || json?.value?.error) {
        const msg = json?.value?.message || json?.value?.error || `WebDriver HTTP ${res.status}`;
        throw new Error(msg);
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

  async _permissionStatus(req) {
    if (!req.platform) {
      throw new AutomationError('INVALID_REQUEST', 'platform is required for permission_status');
    }
    const driver = AUTOMATION_DRIVERS[req.platform];
    const probe = this.permissionChecker
      ? await this.permissionChecker(req.platform)
      : { granted: true, source: 'default_unprobed' };
    return {
      ok: true,
      operation: 'permission_status',
      platform: req.platform,
      driver: driver.driverKey,
      maturity: driver.maturity,
      permissionModel: driver.permissionModel,
      ...probe,
    };
  }

  async _discoverApps(req) {
    if (!req.platform) {
      throw new AutomationError('INVALID_REQUEST', 'platform is required for discover_apps');
    }
    const adapter = createDriverAdapter(req.platform);
    const query = String(req.args.query || '').trim().toLowerCase();
    const limit = Math.min(200, Math.max(1, Number(req.args.limit || 50)));

    let apps;
    if (this.appDiscoverer) {
      apps = await this.appDiscoverer(req.platform, { query, limit });
    } else {
      apps = await this._wd('GET', `/atax/apps?platform=${encodeURIComponent(req.platform)}`, undefined, req.timeoutMs);
    }

    const normalized = (Array.isArray(apps) ? apps : [])
      .map((a) => adapter.normalizeAppRecord(a))
      .filter((a) => !query || a.name.toLowerCase().includes(query) || a.appId.toLowerCase().includes(query))
      .slice(0, limit);

    return { ok: true, operation: 'discover_apps', platform: req.platform, count: normalized.length, apps: normalized };
  }

  async _createSession(req) {
    if (!req.platform) {
      throw new AutomationError('INVALID_REQUEST', 'platform is required for create_session');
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
      newCommandTimeoutSeconds: req.args.newCommandTimeoutSeconds,
      showServerLogs: req.args.showServerLogs,
      serverStartupTimeout: req.args.serverStartupTimeout,
      prerun: req.args.prerun,
      display: req.args.display,
      appArgs: req.args.appArgs,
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
        const coords = adapter.buildScrollPayload({ direction, distance: Number(req.args.distance || 0.6) });
        await this._wd('POST', `/session/${sid}/actions`, {
          actions: [{
            type: 'pointer',
            id: 'finger1',
            parameters: { pointerType: 'touch' },
            actions: [
              { type: 'pointerMove', duration: 0, x: Math.round(coords.startX * 1000), y: Math.round(coords.startY * 1000) },
              { type: 'pointerDown', button: 0 },
              { type: 'pointerMove', duration: 300, x: Math.round(coords.endX * 1000), y: Math.round(coords.endY * 1000) },
              { type: 'pointerUp', button: 0 },
            ],
          }],
        }, t);
        return { ok: true, operation: 'scroll', sessionId: session.sessionId, direction };
      }

      case 'swipe': {
        const { startX, startY, endX, endY, durationMs = 300 } = req.args;
        const nums = [startX, startY, endX, endY].map(Number);
        if (nums.some((n) => !Number.isFinite(n) || n < 0 || n > 1)) {
          throw new AutomationError('INVALID_REQUEST', 'swipe requires normalized startX, startY, endX, endY in [0, 1]');
        }
        await this._wd('POST', `/session/${sid}/actions`, {
          actions: [{
            type: 'pointer',
            id: 'finger1',
            parameters: { pointerType: 'touch' },
            actions: [
              { type: 'pointerMove', duration: 0, x: Math.round(nums[0] * 1000), y: Math.round(nums[1] * 1000) },
              { type: 'pointerDown', button: 0 },
              { type: 'pointerMove', duration: durationMs, x: Math.round(nums[2] * 1000), y: Math.round(nums[3] * 1000) },
              { type: 'pointerUp', button: 0 },
            ],
          }],
        }, t);
        return { ok: true, operation: 'swipe', sessionId: session.sessionId };
      }

      case 'wait_for': {
        const selector = validateSelector(req.args.selector);
        const waitTimeoutMs = Math.min(30000, Math.max(250, Number(req.args.waitTimeoutMs || 5000)));
        const pollIntervalMs = Math.min(2000, Math.max(100, Number(req.args.pollIntervalMs || 250)));
        const deadline = Date.now() + waitTimeoutMs;
        while (Date.now() < deadline) {
          try {
            const elementId = await this._findElement(sid, adapter, selector, pollIntervalMs + 500);
            return { ok: true, operation: 'wait_for', sessionId: session.sessionId, found: true, elementId };
          } catch (err) {
            const mapped = adapter.mapError(err);
            if (mapped.code === 'PERMISSION_DENIED' || mapped.code === 'SESSION_EXPIRED') throw mapped;
          }
          await new Promise((r) => setTimeout(r, pollIntervalMs));
        }
        throw new AutomationError('TIMEOUT', `Timed out waiting for ${selector.strategy}=${selector.value}`);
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
        for (const attr of attributes) {
          try {
            if (attr === 'text') {
              properties.text = await this._wd('GET', `/session/${sid}/element/${elementId}/text`, undefined, t);
            } else {
              properties[attr] = await this._wd('GET', `/session/${sid}/element/${elementId}/attribute/${encodeURIComponent(attr)}`, undefined, t);
            }
          } catch {
            properties[attr] = null;
          }
        }
        return { ok: true, operation: 'read_properties', sessionId: session.sessionId, elementId, properties };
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
}
