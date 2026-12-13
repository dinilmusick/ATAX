import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  ANDROID_AUTOMATION_ACTIONS,
  ANDROID_ACCESSIBILITY_ACTIONS,
  REMOTE_MESSAGE_CONTENT_FORMATS,
  validateHttpsNavigationUrl,
  validateAndroidAutomationCommand,
  validateMessageContentFormat,
} from '../../shared/atax-remote-contracts.mjs';
import { createRemoteControlStore } from './remote-control-store.mjs';
import { handleLocalWorkerRequest } from './local-worker-routes.mjs';
import { ataxRemoteTools } from './local-worker-tools.mjs';

function makeEnv(extra = {}) {
  return {
    ATAX_LOCAL_WORKER_TOKEN: 'worker-secret-token-1234',
    MCP_ATAX_OWNER_JWT_SUBJECT: 'owner-sub-1',
    __localWorkerMemoryStore: {
      workers: new Map(),
      jobs: new Map(),
      fleetUrls: new Set(),
      listeners: new Set(),
    },
    ...extra,
  };
}

function getTool(name) {
  const found = ataxRemoteTools.find((t) => t.name === name);
  assert.ok(found, `Expected MCP tool ${name} to be registered`);
  return found;
}

const ownerPrincipal = { id: 'owner-sub-1', authMethod: 'jwt', scopes: new Set(['atax:read', 'atax:write']) };
const nonOwnerPrincipal = { id: 'other-user', authMethod: 'jwt', scopes: new Set(['atax:read', 'atax:write']) };

test('validateHttpsNavigationUrl allows valid HTTPS and rejects dangerous or non-HTTPS schemes', () => {
  assert.equal(validateHttpsNavigationUrl('https://example.com/path?a=1').valid, true);
  assert.equal(validateHttpsNavigationUrl('https://github.com/dinilmusick/ATAX/pull/1967').valid, true);

  for (const bad of [
    'javascript:alert(1)',
    'JAVASCRIPT:void(0)',
    'file:///etc/passwd',
    'content://com.android.contacts/contacts',
    'data:text/html,<script>alert(1)</script>',
    'intent://scan/#Intent;scheme=zxing;end',
    'http://insecure.example.com',
    'https://example.com/bad\nheader',
    '',
  ]) {
    const res = validateHttpsNavigationUrl(bad);
    assert.equal(res.valid, false, `Expected "${bad}" to be rejected`);
  }
});

test('validateAndroidAutomationCommand enforces typed action allowlist and argument bounds', () => {
  assert.equal(ANDROID_AUTOMATION_ACTIONS.length, 12);
  assert.equal(ANDROID_ACCESSIBILITY_ACTIONS.length, 8);

  // Valid launch_app
  const launch = validateAndroidAutomationCommand({
    workerId: 'SO-51C-android-arm64-v8a',
    action: 'launch_app',
    args: { packageName: 'com.android.chrome' },
  });
  assert.equal(launch.valid, true);
  assert.equal(launch.command.args.packageName, 'com.android.chrome');

  // Invalid action (no arbitrary shell)
  const badAction = validateAndroidAutomationCommand({
    workerId: 'SO-51C-android-arm64-v8a',
    action: 'exec_shell',
    args: { cmd: 'ls' },
  });
  assert.equal(badAction.valid, false);

  // Invalid packageName
  const badPkg = validateAndroidAutomationCommand({
    workerId: 'SO-51C-android-arm64-v8a',
    action: 'launch_app',
    args: { packageName: 'not-a-package; rm -rf /' },
  });
  assert.equal(badPkg.valid, false);

  // ui_click requires selector
  const badClick = validateAndroidAutomationCommand({
    workerId: 'SO-51C-android-arm64-v8a',
    action: 'ui_click',
    args: {},
  });
  assert.equal(badClick.valid, false);

  // ui_input_text enforces 1000 char bound
  const badInput = validateAndroidAutomationCommand({
    workerId: 'SO-51C-android-arm64-v8a',
    action: 'ui_input_text',
    args: { viewId: 'com.app:id/search', inputText: 'a'.repeat(1001) },
  });
  assert.equal(badInput.valid, false);

  // ui_scroll enforces bounded maxSteps <= 5
  const badScroll = validateAndroidAutomationCommand({
    workerId: 'SO-51C-android-arm64-v8a',
    action: 'ui_scroll',
    args: { direction: 'down', maxSteps: 99 },
  });
  assert.equal(badScroll.valid, false);

  // ui_wait_for requires condition
  const badWait = validateAndroidAutomationCommand({
    workerId: 'SO-51C-android-arm64-v8a',
    action: 'ui_wait_for',
    args: { waitTimeoutMs: 2000 },
  });
  assert.equal(badWait.valid, false);
});

test('remote message board supports plain_text, markdown, and html contentFormat with validation', async () => {
  assert.deepEqual(REMOTE_MESSAGE_CONTENT_FORMATS, ['plain_text', 'markdown', 'html']);
  assert.equal(validateMessageContentFormat('markdown').valid, true);
  assert.equal(validateMessageContentFormat('rtf').valid, false);

  const env = makeEnv();
  const store = createRemoteControlStore(env);

  const plain = await store.postMessage('SO-51C-android-arm64-v8a', { body: 'Hello plain' });
  assert.equal(plain.contentFormat, 'plain_text');

  const md = await store.postMessage('SO-51C-android-arm64-v8a', {
    body: '# Build Ready\n- [PR #1967](https://github.com/dinilmusick/ATAX/pull/1967)',
    contentFormat: 'markdown',
  });
  assert.equal(md.contentFormat, 'markdown');
  assert.equal(md.metadata.contentFormat, 'markdown');

  const html = await store.postMessage('SO-51C-android-arm64-v8a', {
    body: '<p><strong>Status</strong>: OK</p>',
    contentFormat: 'html',
  });
  assert.equal(html.contentFormat, 'html');

  await assert.rejects(
    () => store.postMessage('SO-51C-android-arm64-v8a', { body: 'bad', contentFormat: 'javascript' }),
    (err) => err.status === 400
  );
});

test('Android command store enforces idempotency, auto-expiry, cross-worker 403, and bounded retention', async () => {
  const env = makeEnv();
  const store = createRemoteControlStore(env);
  const t0 = Date.parse('2026-12-13T10:00:00.000Z');

  // Submit with idempotencyKey
  const first = await store.submitAndroidAutomationCommand(
    'SO-51C-android-arm64-v8a',
    {
      action: 'list_apps',
      args: { limit: 25, offset: 0 },
      idempotencyKey: 'idem-list-1',
    },
    { actor: 'owner-sub-1', nowMs: t0 }
  );
  assert.equal(first.deduplicated, false);
  assert.equal(first.command.status, 'queued');

  const second = await store.submitAndroidAutomationCommand(
    'SO-51C-android-arm64-v8a',
    {
      action: 'list_apps',
      args: { limit: 25, offset: 0 },
      idempotencyKey: 'idem-list-1',
    },
    { actor: 'owner-sub-1', nowMs: t0 + 1000 }
  );
  assert.equal(second.deduplicated, true);
  assert.equal(second.command.commandId, first.command.commandId);

  // Cross-worker spoofing denied with 403
  await assert.rejects(
    () => store.reportAndroidAutomationResult('other-worker', first.command.commandId, { status: 'succeeded' }),
    (err) => err.status === 403
  );

  // Complete command truthfully
  const done = await store.reportAndroidAutomationResult(
    'SO-51C-android-arm64-v8a',
    first.command.commandId,
    {
      status: 'succeeded',
      result: { apps: [{ packageName: 'com.android.chrome', label: 'Chrome' }], totalCount: 1 },
    },
    { nowMs: t0 + 2000 }
  );
  assert.equal(done.status, 'succeeded');
  assert.equal(done.result.totalCount, 1);

  // Conflicting terminal transition returns 409
  await assert.rejects(
    () => store.reportAndroidAutomationResult('SO-51C-android-arm64-v8a', first.command.commandId, { status: 'failed' }),
    (err) => err.status === 409
  );

  // Accessibility command has 1-hour retention and auto-expires after expiresInMs
  const uiCmd = await store.submitAndroidAutomationCommand(
    'SO-51C-android-arm64-v8a',
    {
      action: 'ui_inspect',
      args: { maxDepth: 6, maxNodes: 50 },
      expiresInMs: 10000,
    },
    { actor: 'owner-sub-1', nowMs: t0 }
  );
  const retentionMs = Date.parse(uiCmd.command.retentionExpiresAt) - t0;
  assert.equal(retentionMs, 60 * 60 * 1000);

  const expired = await store.getAndroidAutomationCommand(uiCmd.command.commandId, { nowMs: t0 + 15000 });
  assert.equal(expired.status, 'expired');
  assert.equal(expired.errorCode, 'COMMAND_EXPIRED');
});

test('HTTP routes deliver SSE android_automation_command only to target worker and handle result + capabilities', async () => {
  const env = makeEnv();
  const authHeaders = { authorization: 'Bearer worker-secret-token-1234' };

  // Open SSE stream for SO-51C
  const abortController = new AbortController();
  const sseReq = new Request('https://atax.example/api/remote/events?workerId=SO-51C-android-arm64-v8a', {
    method: 'GET',
    headers: authHeaders,
    signal: abortController.signal,
  });
  const sseRes = await handleLocalWorkerRequest(sseReq, env);
  assert.equal(sseRes.status, 200);
  const reader = sseRes.body.getReader();
  const decoder = new TextDecoder();

  // Read initial connected event
  const firstChunk = await reader.read();
  assert.match(decoder.decode(firstChunk.value), /event: connected/);

  // Submit command for another worker (should NOT appear on SO-51C stream) and for SO-51C (SHOULD appear)
  const store = createRemoteControlStore(env);
  await store.submitAndroidAutomationCommand('other-android-worker', {
    action: 'open_url',
    args: { url: 'https://example.org' },
  });
  const target = await store.submitAndroidAutomationCommand('SO-51C-android-arm64-v8a', {
    action: 'open_url',
    args: { url: 'https://example.com' },
  });

  const cmdChunk = await reader.read();
  const sseText = decoder.decode(cmdChunk.value);
  assert.match(sseText, /event: android_automation_command/);
  assert.match(sseText, new RegExp(target.command.commandId));
  assert.doesNotMatch(sseText, /other-android-worker/);
  abortController.abort();

  // Device fetches pending commands
  const listRes = await handleLocalWorkerRequest(
    new Request('https://atax.example/api/remote/android/commands?workerId=SO-51C-android-arm64-v8a&pendingOnly=true', {
      method: 'GET',
      headers: authHeaders,
    }),
    env
  );
  assert.equal(listRes.status, 200);
  const listJson = await listRes.json();
  assert.equal(listJson.count, 1);
  assert.equal(listJson.commands[0].commandId, target.command.commandId);

  // Device posts result (requires_user_action due to background launch restriction)
  const resultRes = await handleLocalWorkerRequest(
    new Request(`https://atax.example/api/remote/android/commands/${target.command.commandId}/result`, {
      method: 'POST',
      headers: { ...authHeaders, 'content-type': 'application/json' },
      body: JSON.stringify({
        workerId: 'SO-51C-android-arm64-v8a',
        status: 'requires_user_action',
        result: { notificationPosted: true, url: 'https://example.com/' },
        errorCode: 'BACKGROUND_LAUNCH_RESTRICTED',
        errorMessage: 'Tap the notification to open the link.',
      }),
    }),
    env
  );
  assert.equal(resultRes.status, 200);
  const resultJson = await resultRes.json();
  assert.equal(resultJson.command.status, 'requires_user_action');

  // Device reports capabilities
  const capRes = await handleLocalWorkerRequest(
    new Request('https://atax.example/api/remote/android/capabilities', {
      method: 'POST',
      headers: { ...authHeaders, 'content-type': 'application/json' },
      body: JSON.stringify({
        workerId: 'SO-51C-android-arm64-v8a',
        accessibilityEnabled: true,
        accessibilityServiceRunning: true,
        installedAppCount: 42,
        supportedActions: ANDROID_AUTOMATION_ACTIONS,
        androidSdk: 34,
        deviceModel: 'Sony SO-51C',
      }),
    }),
    env
  );
  assert.equal(capRes.status, 200);
  const capJson = await capRes.json();
  assert.equal(capJson.capabilities.accessibilityEnabled, true);
  assert.equal(capJson.capabilities.installedAppCount, 42);
});

test('MCP Android automation tools enforce owner authorization and end-to-end command inspection', async () => {
  const env = makeEnv();
  const ctx = { env, fetcher: fetch };

  const appsListTool = getTool('atax_compute_remote_android_apps_list');
  const launchTool = getTool('atax_compute_remote_android_app_launch');
  const openUrlTool = getTool('atax_compute_remote_android_open_url');
  const statusTool = getTool('atax_compute_remote_android_accessibility_status');
  const a11yTool = getTool('atax_compute_remote_android_accessibility_command');
  const inspectTool = getTool('atax_compute_remote_android_command_inspect');
  const msgTool = getTool('atax_compute_remote_message_send');

  // Non-owner blocked from mutating Android automation tools
  await assert.rejects(
    () => launchTool.invoke({ workerId: 'SO-51C-android-arm64-v8a', packageName: 'com.android.chrome' }, null, nonOwnerPrincipal, ctx),
    (err) => err.status === 403
  );

  // Owner dispatches list_apps, launch_app, open_url, ui_inspect
  const listRes = await appsListTool.invoke({ workerId: 'SO-51C-android-arm64-v8a', limit: 30 }, null, ownerPrincipal, ctx);
  assert.equal(listRes.ok, true);
  assert.equal(listRes.command.action, 'list_apps');

  const launchRes = await launchTool.invoke({ workerId: 'SO-51C-android-arm64-v8a', packageName: 'com.android.chrome' }, null, ownerPrincipal, ctx);
  assert.equal(launchRes.ok, true);
  assert.equal(launchRes.command.action, 'launch_app');

  const urlRes = await openUrlTool.invoke({ workerId: 'SO-51C-android-arm64-v8a', url: 'https://atax.dev' }, null, ownerPrincipal, ctx);
  assert.equal(urlRes.ok, true);
  assert.equal(urlRes.command.action, 'open_url');

  const uiRes = await a11yTool.invoke(
    { workerId: 'SO-51C-android-arm64-v8a', action: 'ui_inspect', args: { maxDepth: 5 } },
    null,
    ownerPrincipal,
    ctx
  );
  assert.equal(uiRes.ok, true);
  assert.equal(uiRes.command.action, 'ui_inspect');

  // Inspect command by ID & list by workerId
  const inspected = await inspectTool.invoke({ commandId: uiRes.command.commandId }, null, ownerPrincipal, ctx);
  assert.equal(inspected.command.commandId, uiRes.command.commandId);

  const all = await inspectTool.invoke({ workerId: 'SO-51C-android-arm64-v8a' }, null, ownerPrincipal, ctx);
  assert.equal(all.count, 4);

  // Accessibility status read
  const status = await statusTool.invoke({ workerId: 'SO-51C-android-arm64-v8a' }, null, ownerPrincipal, ctx);
  assert.equal(status.ok, true);
  assert.equal(status.capabilities.accessibilityEnabled, false);

  // Rich message send via MCP
  const sentMsg = await msgTool.invoke(
    { workerId: 'SO-51C-android-arm64-v8a', body: '**Hello** Android', contentFormat: 'markdown' },
    null,
    ownerPrincipal,
    ctx
  );
  assert.equal(sentMsg.message.contentFormat, 'markdown');
});

test('Supabase migration enables strict RLS and Realtime publication for Android automation tables', () => {
  const sql = fs.readFileSync(
    path.resolve('supabase/migrations/20261213120000_atax_remote_android_automation.sql'),
    'utf8'
  );
  assert.match(sql, /create table if not exists public\.atax_remote_android_commands/i);
  assert.match(sql, /create table if not exists public\.atax_remote_android_capabilities/i);
  assert.match(sql, /alter table public\.atax_remote_android_commands enable row level security/i);
  assert.match(sql, /alter table public\.atax_remote_android_capabilities enable row level security/i);
  assert.match(sql, /atax_remote_android_commands_deny_all_public/i);
  assert.match(sql, /atax_remote_android_capabilities_deny_all_public/i);
  assert.match(sql, /alter publication supabase_realtime add table public\.atax_remote_android_commands/i);
});
