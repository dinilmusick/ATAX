import test from 'node:test';
import assert from 'node:assert/strict';
import { createLocalBrowserRuntime, detectLocalBrowserEngines } from './browser-runtime.mjs';

test('detectLocalBrowserEngines advertises macOS and Linux capabilities accurately', () => {
  const mac = detectLocalBrowserEngines({
    platform: 'darwin',
    existsSync: (p) => p === '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    env: {},
  });
  assert.equal(mac.platform, 'macos');
  assert.ok(mac.engines.includes('chrome'));
  assert.equal(mac.headful, true);

  const linuxHeadless = detectLocalBrowserEngines({
    platform: 'linux',
    existsSync: (p) => p === '/usr/bin/chromium',
    env: {},
  });
  assert.equal(linuxHeadless.platform, 'linux');
  assert.ok(linuxHeadless.engines.includes('chromium'));
  assert.equal(linuxHeadless.headful, false);
});

test('local worker browser runtime lifecycle, SSRF guard, lease fencing, reconnection, and shutdown', async () => {
  const events = [];
  const runtime = createLocalBrowserRuntime({
    workerId: 'mac-studio-1',
    platform: 'darwin',
    maxConcurrentSessions: 2,
    existsSync: () => false,
    env: {},
  });
  runtime.onEvent((e) => events.push(e));

  const hb0 = runtime.buildHeartbeat();
  assert.equal(hb0.workerId, 'mac-studio-1');
  assert.equal(hb0.online, true);
  assert.equal(hb0.activeSessions, 0);
  assert.equal(hb0.capabilities.liveView, true);
  assert.equal(hb0.capabilities.inputControl, true);

  const session = await runtime.createSession({
    sessionId: 'bsess_local_1',
    ownerSubject: 'operator-1',
    startUrl: 'https://example.com',
    leaseEpoch: 2,
  });
  assert.equal(session.provider, 'atax_remote');
  assert.equal(runtime.buildHeartbeat().activeSessions, 1);

  // SSRF blocked on navigation
  const ssrfRes = await runtime.executeCommand(session.providerSessionId, {
    commandId: 'cmd_ssrf',
    sessionId: 'bsess_local_1',
    leaseEpoch: 2,
    type: 'navigate',
    payload: { url: 'http://169.254.169.254/latest/meta-data/' },
  });
  assert.equal(ssrfRes.ok, false);
  assert.match(ssrfRes.error, /SSRF/i);

  // Stale lease epoch fenced
  const staleRes = await runtime.executeCommand(session.providerSessionId, {
    commandId: 'cmd_stale',
    sessionId: 'bsess_local_1',
    leaseEpoch: 1,
    type: 'navigate',
    payload: { url: 'https://example.org' },
  });
  assert.equal(staleRes.ok, false);
  assert.match(staleRes.error, /fenced/i);

  // Valid navigation, screenshot, checkpoint
  const navRes = await runtime.executeCommand(session.providerSessionId, {
    commandId: 'cmd_nav',
    sessionId: 'bsess_local_1',
    leaseEpoch: 2,
    type: 'navigate',
    payload: { url: 'https://example.org/app', title: 'Example App' },
  });
  assert.equal(navRes.ok, true);
  assert.equal(navRes.url, 'https://example.org/app');

  const shotRes = await runtime.executeCommand(session.providerSessionId, {
    commandId: 'cmd_shot',
    sessionId: 'bsess_local_1',
    leaseEpoch: 2,
    type: 'screenshot',
    payload: {},
  });
  assert.equal(shotRes.ok, true);
  assert.ok(shotRes.screenshotBase64 && shotRes.screenshotBase64.length > 20);

  // Reconnect with newer epoch succeeds; older epoch fails
  await assert.rejects(() => runtime.reconnectSession(session.providerSessionId, 1), /Stale lease epoch/i);
  const reconnected = await runtime.reconnectSession(session.providerSessionId, 3);
  assert.equal(reconnected.providerSessionId, session.providerSessionId);

  // Graceful shutdown closes active sessions and marks worker offline
  const shut = await runtime.shutdown();
  assert.equal(shut.closedSessions, 1);
  assert.equal(runtime.buildHeartbeat().online, false);
  assert.equal(runtime.buildHeartbeat().activeSessions, 0);
  assert.ok(events.some((e) => e.type === 'runtime_shutdown'));
});
