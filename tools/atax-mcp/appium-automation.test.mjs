/**
 * Mocked End-to-End Test Suite for Unified Appium Automation Engine.
 *
 * Test Classification: MOCKED (local loopback W3C WebDriver HTTP server).
 * Does NOT claim physical-device or simulator execution.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import {
  AUTOMATION_DRIVERS,
  AUTOMATION_PLATFORMS,
  AutomationError,
  validateAppiumEndpointUrl,
  validateNavigationUrl,
} from '../../shared/appium-automation/appium-automation-contracts.mjs';
import { AppiumAutomationEngine } from '../../shared/appium-automation/appium-automation-engine.mjs';
import { AppiumServerLifecycle } from '../../shared/appium-automation/appium-server-lifecycle.mjs';
import { createDriverAdapter } from '../../shared/appium-automation/driver-adapters.mjs';
import { translateLegacyAndroidCommand } from '../../shared/appium-automation/legacy-android-adapter.mjs';

function startMockAppiumServer() {
  let seq = 0;
  const sessions = new Map();
  const requests = [];

  const server = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const rawBody = Buffer.concat(chunks).toString('utf8');
    const body = rawBody ? JSON.parse(rawBody) : null;
    requests.push({ method: req.method, url: req.url, body });

    res.setHeader('content-type', 'application/json');
    const send = (status, value) => {
      res.writeHead(status);
      res.end(JSON.stringify({ value }));
    };

    if (req.method === 'GET' && req.url === '/status') {
      return send(200, { ready: true, build: { version: 'mock-3.0.0' } });
    }

    if (req.method === 'POST' && req.url === '/session') {
      const caps = body?.capabilities?.alwaysMatch || {};
      if (caps['appium:bundleId'] === 'com.denied.permission') {
        return send(500, {
          error: 'unknown error',
          message: 'Accessibility permission not granted for Xcode Helper.app',
        });
      }
      const sid = `wd_${++seq}`;
      sessions.set(sid, { caps, text: '', url: null, lastApp: caps['appium:appPackage'] || caps['appium:bundleId'] || caps['appium:app'] || null });
      return send(200, { sessionId: sid, capabilities: caps });
    }

    const m = req.url.match(/^\/session\/([^/]+)(.*)$/);
    if (!m) return send(404, { error: 'unknown command', message: `Unhandled ${req.method} ${req.url}` });
    const [, sid, rest] = m;
    const sess = sessions.get(sid);
    if (!sess) return send(404, { error: 'invalid session id', message: 'Invalid session id' });

    if (req.method === 'DELETE' && rest === '') {
      sessions.delete(sid);
      return send(200, null);
    }
    if (req.method === 'POST' && rest === '/execute/sync') {
      if (body?.script?.includes('launch') || body?.script?.includes('activate')) {
        sess.lastApp = body.args?.[0]?.appId || body.args?.[0]?.bundleId || body.args?.[0]?.app;
      }
      if (body?.script?.includes('terminate')) {
        sess.lastApp = null;
      }
      return send(200, null);
    }
    if (req.method === 'POST' && rest === '/url') {
      sess.url = body?.url;
      return send(200, null);
    }
    if (req.method === 'GET' && rest === '/source') {
      return send(200, `<App name="${sess.lastApp || 'Desktop'}"><Button id="new_note" text="New Note"/><TextField id="editor" text="${sess.text}"/></App>`);
    }
    if (req.method === 'POST' && rest === '/element') {
      if (String(body?.value || '').includes('missing')) {
        return send(404, { error: 'no such element', message: 'No such element found' });
      }
      return send(200, { 'element-6066-11e4-a52e-4f735466cecf': `el_${body?.value || '1'}` });
    }
    if (req.method === 'POST' && rest === '/elements') {
      return send(200, [{ 'element-6066-11e4-a52e-4f735466cecf': 'el_1' }, { 'element-6066-11e4-a52e-4f735466cecf': 'el_2' }]);
    }
    if (req.method === 'POST' && rest.endsWith('/click')) {
      return send(200, null);
    }
    if (req.method === 'POST' && rest.endsWith('/clear')) {
      sess.text = '';
      return send(200, null);
    }
    if (req.method === 'POST' && rest.endsWith('/value')) {
      sess.text = body?.text || '';
      return send(200, null);
    }
    if (req.method === 'POST' && rest === '/actions') {
      return send(200, null);
    }
    if (req.method === 'GET' && rest === '/screenshot') {
      return send(200, Buffer.from('mock-png-bytes').toString('base64'));
    }
    if (req.method === 'GET' && rest === '/alert/text') {
      return send(200, 'Allow notifications?');
    }
    if (req.method === 'GET' && rest.endsWith('/text')) {
      return send(200, sess.text || 'New Note');
    }
    if (req.method === 'GET' && rest.includes('/attribute/')) {
      const attr = rest.split('/attribute/')[1];
      return send(200, attr === 'enabled' ? 'true' : sess.text || 'mock');
    }
    if (req.method === 'POST' && (rest === '/alert/accept' || rest === '/alert/dismiss')) {
      return send(200, null);
    }
    return send(404, { error: 'unknown command', message: `Unhandled ${req.method} ${rest}` });
  });

  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      resolve({
        endpointUrl: `http://127.0.0.1:${port}`,
        requests,
        sessions,
        close: () => new Promise((r) => server.close(r)),
      });
    });
  });
}

test('platform driver matrix documents all 4 platforms honestly', () => {
  assert.deepEqual(AUTOMATION_PLATFORMS, ['android', 'ios', 'macos', 'linux']);
  assert.equal(AUTOMATION_DRIVERS.android.automationName, 'UiAutomator2');
  assert.equal(AUTOMATION_DRIVERS.ios.automationName, 'XCUITest');
  assert.equal(AUTOMATION_DRIVERS.macos.automationName, 'Mac2');
  assert.equal(AUTOMATION_DRIVERS.linux.automationName, 'Linux');
  assert.equal(AUTOMATION_DRIVERS.linux.maturity, 'emerging_official');
  assert.ok(AUTOMATION_DRIVERS.linux.limitations.length >= 3);
});

test('security invariants reject public plaintext Appium endpoints and unsafe URLs', () => {
  assert.equal(validateAppiumEndpointUrl('http://127.0.0.1:4723'), 'http://127.0.0.1:4723');
  assert.throws(() => validateAppiumEndpointUrl('http://0.0.0.0:4723'), AutomationError);
  assert.throws(() => validateAppiumEndpointUrl('http://192.168.1.10:4723'), AutomationError);
  assert.throws(() => new AppiumServerLifecycle({ host: '0.0.0.0', port: 4723 }), AutomationError);

  assert.equal(validateNavigationUrl('https://example.com/notes'), 'https://example.com/notes');
  for (const bad of ['javascript:alert(1)', 'file:///etc/passwd', 'http://insecure.example.com', 'intent://scan']) {
    assert.throws(() => validateNavigationUrl(bad), AutomationError);
  }
});

test('multi-app generic workflow (Notes + Browser) executes end-to-end across all 4 platforms (mocked)', async () => {
  const mock = await startMockAppiumServer();
  try {
    const engine = new AppiumAutomationEngine({
      endpointUrl: mock.endpointUrl,
      appDiscoverer: async (platform) => [
        { appId: platform === 'android' ? 'com.example.notes' : platform === 'linux' ? 'gnome-notes' : 'com.apple.Notes', name: 'Notes' },
        { appId: platform === 'android' ? 'com.android.chrome' : platform === 'linux' ? 'firefox' : 'com.apple.Safari', name: 'Browser' },
      ],
    });

    for (const platform of AUTOMATION_PLATFORMS) {
      const ownerId = `wf_${platform}`;
      const discovered = await engine.execute({ ownerId, platform, operation: 'discover_apps', args: { query: 'note' } });
      assert.equal(discovered.count, 1);
      const notesAppId = discovered.apps[0].appId;

      const created = await engine.execute({ ownerId, platform, operation: 'create_session', args: { appId: notesAppId } });
      assert.equal(created.reused, false);
      const sessionId = created.session.sessionId;

      // Session reuse for same owner/platform/app
      const reused = await engine.execute({ ownerId, platform, operation: 'create_session', args: { appId: notesAppId } });
      assert.equal(reused.reused, true);
      assert.equal(reused.session.sessionId, sessionId);

      // Launch Notes, inspect, find, click, input text, scroll, screenshot, properties, dialog
      await engine.execute({ ownerId, sessionId, operation: 'launch_app', args: { appId: notesAppId } });
      const ui = await engine.execute({ ownerId, sessionId, operation: 'inspect_ui' });
      assert.match(ui.source, /New Note/);

      const found = await engine.execute({ ownerId, sessionId, operation: 'find_elements', args: { selector: { strategy: 'text', value: 'New Note' } } });
      assert.equal(found.count, 2);

      await engine.execute({ ownerId, sessionId, operation: 'click_element', args: { selector: { strategy: 'id', value: 'new_note' } } });
      await engine.execute({ ownerId, sessionId, operation: 'input_text', args: { selector: { strategy: 'id', value: 'editor' }, text: 'ATAX unified test', clearExisting: true } });

      const props = await engine.execute({ ownerId, sessionId, operation: 'read_properties', args: { selector: { strategy: 'id', value: 'editor' }, attributes: ['text', 'enabled'] } });
      assert.equal(props.properties.text, 'ATAX unified test');
      assert.equal(props.properties.enabled, 'true');

      await engine.execute({ ownerId, sessionId, operation: 'scroll', args: { direction: 'down' } });
      const shot = await engine.execute({ ownerId, sessionId, operation: 'screenshot' });
      assert.equal(shot.format, 'png');
      assert.ok(shot.base64.length > 0);

      const dlg = await engine.execute({ ownerId, sessionId, operation: 'handle_dialog', args: { action: 'get_text' } });
      assert.equal(dlg.text, 'Allow notifications?');

      // Switch to Browser app using the same generic interface
      await engine.execute({ ownerId, sessionId, operation: 'launch_app', args: { url: 'https://example.com' } });

      // Terminate session cleanly
      const term = await engine.execute({ ownerId, sessionId, operation: 'terminate_session' });
      assert.equal(term.status, 'terminated');
    }
  } finally {
    await mock.close();
  }
});

test('session ownership, idempotency, permission-denied, and error handling', async () => {
  const mock = await startMockAppiumServer();
  try {
    const engine = new AppiumAutomationEngine({ endpointUrl: mock.endpointUrl });

    // Create session for owner A with idempotency key
    const r1 = await engine.execute({
      ownerId: 'wf_owner_a',
      platform: 'macos',
      operation: 'create_session',
      idempotencyKey: 'create-1',
      args: { appId: 'com.apple.Notes' },
    });
    const r2 = await engine.execute({
      ownerId: 'wf_owner_a',
      platform: 'macos',
      operation: 'create_session',
      idempotencyKey: 'create-1',
      args: { appId: 'com.apple.Notes' },
    });
    assert.equal(r2.replayed, true);
    assert.equal(r2.session.sessionId, r1.session.sessionId);

    // Owner B cannot access or terminate Owner A's session
    await assert.rejects(
      () => engine.execute({ ownerId: 'wf_owner_b', sessionId: r1.session.sessionId, operation: 'inspect_ui' }),
      (err) => err instanceof AutomationError && err.code === 'SESSION_OWNERSHIP_DENIED'
    );
    await assert.rejects(
      () => engine.execute({ ownerId: 'wf_owner_b', sessionId: r1.session.sessionId, operation: 'terminate_session' }),
      (err) => err instanceof AutomationError && err.code === 'SESSION_OWNERSHIP_DENIED'
    );

    // Element not found maps cleanly
    await assert.rejects(
      () => engine.execute({ ownerId: 'wf_owner_a', sessionId: r1.session.sessionId, operation: 'click_element', args: { selector: { strategy: 'id', value: 'missing_btn' } } }),
      (err) => err instanceof AutomationError && err.code === 'ELEMENT_NOT_FOUND'
    );

    // Permission denied surfaces clearly without silent bypass
    await assert.rejects(
      () => engine.execute({ ownerId: 'wf_owner_a', platform: 'macos', operation: 'create_session', args: { appId: 'com.denied.permission' } }),
      (err) => err instanceof AutomationError && err.code === 'PERMISSION_DENIED' && err.details.requiresUserConsent === true
    );

    // Session expiration reaper cleans up stale sessions
    engine.sessions.idleTimeoutMs = 5;
    engine.sessions.sessions.get(r1.session.sessionId).idleExpiresAt = Date.now() - 1;
    const reaped = await engine.sessions.reapExpired();
    assert.equal(reaped, 1);
    await assert.rejects(
      () => engine.execute({ ownerId: 'wf_owner_a', sessionId: r1.session.sessionId, operation: 'inspect_ui' }),
      (err) => err instanceof AutomationError && err.code === 'SESSION_NOT_FOUND'
    );
  } finally {
    await mock.close();
  }
});

test('legacy Android AccessibilityService adapter translates existing actions cleanly', () => {
  const mappedClick = translateLegacyAndroidCommand(
    { action: 'ui_click', args: { viewId: 'com.android.chrome:id/search_box' } },
    { ownerId: 'wf_legacy', sessionId: 'atax_sess_1' }
  );
  assert.equal(mappedClick.operation, 'click_element');
  assert.deepEqual(mappedClick.args.selector, { strategy: 'id', value: 'com.android.chrome:id/search_box' });

  const mappedText = translateLegacyAndroidCommand(
    { action: 'ui_input_text', args: { text: 'Search', inputText: 'hello', clearExisting: true } },
    { ownerId: 'wf_legacy', sessionId: 'atax_sess_1' }
  );
  assert.equal(mappedText.operation, 'input_text');
  assert.equal(mappedText.args.text, 'hello');

  const adapter = createDriverAdapter('android');
  const caps = adapter.buildCapabilities({ appId: 'com.example.notes' });
  assert.equal(caps['appium:autoGrantPermissions'], false);
});
