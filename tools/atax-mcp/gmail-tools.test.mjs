import test from 'node:test';
import assert from 'node:assert/strict';
import { gmailTools, encodeBase64Url, decodeBase64Url, buildRawEmail } from './gmail-tools.mjs';
import { discoverProviderIdentity } from './provider-identity.mjs';
import { getProviderManifest } from './provider-manifests.mjs';

const ownerPrincipal = {
  id: 'owner-sub-123',
  authMethod: 'jwt',
  scopes: new Set(['atax:read', 'atax:write']),
};

const baseEnv = {
  MCP_ATAX_OWNER_JWT_SUBJECT: 'owner-sub-123',
  GMAIL_TOKEN_PRIMARY: 'ya29.test-access-token-12345',
};

function findTool(name) {
  const found = gmailTools.find((t) => t.name === name);
  assert.ok(found, `Expected Gmail tool ${name} to exist`);
  return found;
}

function jsonResponse(payload, status = 200) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

test('Gmail provider manifest is registered with email capability', () => {
  const manifest = getProviderManifest('gmail');
  assert.ok(manifest);
  assert.equal(manifest.provider_id, 'gmail');
  assert.ok(manifest.capabilities.includes('email'));
});

test('UTF-8 base64url encode/decode and RFC 2822 email builder', () => {
  const sample = 'Hello ATAX — café 🚀';
  const encoded = encodeBase64Url(sample);
  assert.equal(decodeBase64Url(encoded), sample);

  const raw = buildRawEmail({
    to: 'alice@example.com',
    cc: 'bob@example.com',
    subject: 'Status Update',
    body_text: 'Plain body',
    body_html: '<p>HTML body</p>',
  });
  const decoded = decodeBase64Url(raw);
  assert.match(decoded, /To: alice@example\.com/);
  assert.match(decoded, /Cc: bob@example\.com/);
  assert.match(decoded, /Subject: Status Update/);
  assert.match(decoded, /multipart\/alternative/);
  assert.match(decoded, /Plain body/);
  assert.match(decoded, /<p>HTML body<\/p>/);
});

test('atax_gmail_profile_get and atax_gmail_labels_list work with direct Bearer token', async () => {
  const calls = [];
  const fetcher = async (url, init) => {
    calls.push({ url, method: init?.method, auth: init?.headers?.authorization });
    if (url.endsWith('/users/me/profile')) {
      return jsonResponse({
        emailAddress: 'dinil@example.com',
        messagesTotal: 142,
        threadsTotal: 64,
        historyId: '987654',
      });
    }
    if (url.endsWith('/users/me/labels')) {
      return jsonResponse({
        labels: [
          { id: 'INBOX', name: 'INBOX', type: 'system' },
          { id: 'Label_1', name: 'ATAX Alerts', type: 'user' },
        ],
      });
    }
    return jsonResponse({ error: { message: 'Not found' } }, 404);
  };

  const profile = await findTool('atax_gmail_profile_get').invoke({}, null, ownerPrincipal, { env: baseEnv, fetcher });
  assert.equal(profile.email_address, 'dinil@example.com');
  assert.equal(profile.messages_total, 142);
  assert.equal(calls[0].auth, 'Bearer ya29.test-access-token-12345');

  const labels = await findTool('atax_gmail_labels_list').invoke({}, null, ownerPrincipal, { env: baseEnv, fetcher });
  assert.equal(labels.count, 2);
  assert.equal(labels.labels[1].name, 'ATAX Alerts');
});

test('OAuth2 refresh token exchange works for Gmail tools and identity probe', async () => {
  const refreshEnv = {
    MCP_ATAX_OWNER_JWT_SUBJECT: 'owner-sub-123',
    MCP_UNIFIED_ACCOUNTS_JSON: JSON.stringify([
      {
        provider: 'gmail',
        alias: 'WORK',
        token: '1//0g-test-refresh-token',
        metadata: {
          client_id: 'client-id-123',
          client_secret: 'client-secret-456',
        },
      },
    ]),
  };

  let tokenRefreshCalls = 0;
  const fetcher = async (url, init) => {
    if (url === 'https://oauth2.googleapis.com/token') {
      tokenRefreshCalls += 1;
      assert.equal(init.method, 'POST');
      assert.match(String(init.body), /grant_type=refresh_token/);
      assert.match(String(init.body), /client_id=client-id-123/);
      return jsonResponse({ access_token: 'ya29.fresh-token-999', expires_in: 3600 });
    }
    if (url.endsWith('/users/me/profile')) {
      assert.equal(init.headers.authorization || init.headers.Authorization, 'Bearer ya29.fresh-token-999');
      return jsonResponse({ emailAddress: 'work@example.com', messagesTotal: 10, threadsTotal: 5, historyId: '111' });
    }
    return jsonResponse({}, 404);
  };

  const profile = await findTool('atax_gmail_profile_get').invoke(
    { account: 'WORK' },
    null,
    ownerPrincipal,
    { env: refreshEnv, fetcher }
  );
  assert.equal(profile.email_address, 'work@example.com');
  assert.equal(tokenRefreshCalls, 1);

  const probe = await discoverProviderIdentity(
    {
      provider: 'gmail',
      alias: 'WORK',
      token: '1//0g-test-refresh-token',
      metadata: { client_id: 'client-id-123', client_secret: 'client-secret-456' },
    },
    fetcher
  );
  assert.equal(probe.ok, true);
  assert.equal(probe.verifiedIdentity, 'work@example.com');
  assert.equal(probe.identity.primary_email, 'work@example.com');
});

test('atax_gmail_messages_list, atax_gmail_message_get, and atax_gmail_thread_get decode MIME payloads', async () => {
  const fullMsg = {
    id: 'msg_001',
    threadId: 'thr_001',
    labelIds: ['INBOX', 'UNREAD'],
    snippet: 'Deploy succeeded',
    internalDate: '1700000000000',
    sizeEstimate: 2048,
    payload: {
      mimeType: 'multipart/mixed',
      headers: [
        { name: 'From', value: 'ci@example.com' },
        { name: 'To', value: 'dinil@example.com' },
        { name: 'Subject', value: 'Build Green' },
        { name: 'Date', value: 'Mon, 1 Jan 2026 10:00:00 +0000' },
      ],
      parts: [
        {
          mimeType: 'text/plain',
          body: { data: encodeBase64Url('All tests passed!') },
        },
        {
          mimeType: 'application/pdf',
          filename: 'report.pdf',
          body: { size: 4096, attachmentId: 'att_1' },
        },
      ],
    },
  };

  const fetcher = async (url) => {
    if (url.includes('/users/me/messages?')) {
      return jsonResponse({ messages: [{ id: 'msg_001', threadId: 'thr_001' }], resultSizeEstimate: 1 });
    }
    if (url.includes('/users/me/messages/msg_001')) {
      return jsonResponse(fullMsg);
    }
    if (url.includes('/users/me/threads/thr_001')) {
      return jsonResponse({ id: 'thr_001', historyId: '555', messages: [fullMsg] });
    }
    return jsonResponse({}, 404);
  };

  const listed = await findTool('atax_gmail_messages_list').invoke(
    { q: 'is:unread', include_headers: true },
    null,
    ownerPrincipal,
    { env: baseEnv, fetcher }
  );
  assert.equal(listed.count, 1);
  assert.equal(listed.messages[0].headers.subject, 'Build Green');

  const msg = await findTool('atax_gmail_message_get').invoke(
    { message_id: 'msg_001' },
    null,
    ownerPrincipal,
    { env: baseEnv, fetcher }
  );
  assert.equal(msg.text_body, 'All tests passed!');
  assert.equal(msg.attachments.length, 1);
  assert.equal(msg.attachments[0].filename, 'report.pdf');

  const thread = await findTool('atax_gmail_thread_get').invoke(
    { thread_id: 'thr_001' },
    null,
    ownerPrincipal,
    { env: baseEnv, fetcher }
  );
  assert.equal(thread.message_count, 1);
  assert.equal(thread.messages[0].text_body, 'All tests passed!');
});

test('atax_gmail_draft_create, send, modify, trash, untrash, and guarded permanent delete', async () => {
  const methods = [];
  const fetcher = async (url, init) => {
    methods.push({ method: init.method, url });
    if (url.endsWith('/users/me/drafts') && init.method === 'POST') {
      return jsonResponse({ id: 'dr_1', message: { id: 'm_dr_1', threadId: 't_1' } });
    }
    if (url.endsWith('/users/me/messages/send') && init.method === 'POST') {
      return jsonResponse({ id: 'm_sent_1', threadId: 't_1', labelIds: ['SENT'] });
    }
    if (url.endsWith('/users/me/drafts/send') && init.method === 'POST') {
      return jsonResponse({ id: 'm_sent_2', threadId: 't_1', labelIds: ['SENT'] });
    }
    if (url.endsWith('/users/me/messages/m_1/modify') && init.method === 'POST') {
      return jsonResponse({ id: 'm_1', threadId: 't_1', labelIds: ['INBOX'] });
    }
    if (url.endsWith('/users/me/messages/m_1/trash') && init.method === 'POST') {
      return jsonResponse({ id: 'm_1', threadId: 't_1', labelIds: ['TRASH'] });
    }
    if (url.endsWith('/users/me/messages/m_1/untrash') && init.method === 'POST') {
      return jsonResponse({ id: 'm_1', threadId: 't_1', labelIds: ['INBOX'] });
    }
    if (url.endsWith('/users/me/messages/m_1') && init.method === 'DELETE') {
      return new Response(null, { status: 204 });
    }
    return jsonResponse({}, 404);
  };

  const draft = await findTool('atax_gmail_draft_create').invoke(
    { to: 'team@example.com', subject: 'Hello', body_text: 'Draft text' },
    null,
    ownerPrincipal,
    { env: baseEnv, fetcher }
  );
  assert.equal(draft.draft_id, 'dr_1');

  const sent = await findTool('atax_gmail_message_send').invoke(
    { to: 'team@example.com', subject: 'Hello', body_text: 'Live send' },
    null,
    ownerPrincipal,
    { env: baseEnv, fetcher }
  );
  assert.equal(sent.message_id, 'm_sent_1');

  const sentDraft = await findTool('atax_gmail_message_send').invoke(
    { draft_id: 'dr_1' },
    null,
    ownerPrincipal,
    { env: baseEnv, fetcher }
  );
  assert.equal(sentDraft.sent_from_draft_id, 'dr_1');

  const mod = await findTool('atax_gmail_message_modify').invoke(
    { message_id: 'm_1', remove_label_ids: ['UNREAD'] },
    null,
    ownerPrincipal,
    { env: baseEnv, fetcher }
  );
  assert.deepEqual(mod.label_ids, ['INBOX']);

  const trashed = await findTool('atax_gmail_message_delete').invoke(
    { message_id: 'm_1' },
    null,
    ownerPrincipal,
    { env: baseEnv, fetcher }
  );
  assert.equal(trashed.action, 'trashed');

  const untrashed = await findTool('atax_gmail_message_delete').invoke(
    { message_id: 'm_1', action: 'untrash' },
    null,
    ownerPrincipal,
    { env: baseEnv, fetcher }
  );
  assert.equal(untrashed.action, 'untrashed');

  await assert.rejects(
    () =>
      findTool('atax_gmail_message_delete').invoke(
        { message_id: 'm_1', action: 'delete' },
        null,
        ownerPrincipal,
        { env: baseEnv, fetcher }
      ),
    /confirm_permanent_delete/
  );

  const permDeleted = await findTool('atax_gmail_message_delete').invoke(
    { message_id: 'm_1', action: 'delete', confirm_permanent_delete: true },
    null,
    ownerPrincipal,
    { env: baseEnv, fetcher }
  );
  assert.equal(permDeleted.deleted, true);
  assert.equal(permDeleted.action, 'permanently_deleted');
});
