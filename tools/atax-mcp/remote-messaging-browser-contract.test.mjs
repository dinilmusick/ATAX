import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { GROUP_CHANNEL_PREFIX, isGroupChannelId } from './remote-control-store.mjs';
import { handleLocalWorkerRequest } from './local-worker-routes.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..', '..');

test('Main ATAX chat integrates BrowserWorkspaceView directly in conversation pane', () => {
  const messagingSrc = fs.readFileSync(
    path.join(repoRoot, 'src/components/RemoteMessagingView.tsx'),
    'utf8'
  );
  const browserSrc = fs.readFileSync(
    path.join(repoRoot, 'src/components/BrowserWorkspaceView.tsx'),
    'utf8'
  );
  const appSrc = fs.readFileSync(path.join(repoRoot, 'src/App.tsx'), 'utf8');

  assert.match(messagingSrc, /import\s+\{\s*BrowserWorkspaceView\s*\}\s+from\s+['"]\.\/BrowserWorkspaceView['"]/);
  assert.match(messagingSrc, /data-testid="remote-messaging-browser-toggle"/);
  assert.match(messagingSrc, /data-testid="remote-messaging-browser-pane"/);
  assert.match(messagingSrc, /<BrowserWorkspaceView[\s\S]*embedded/);
  assert.match(messagingSrc, /scopedWorkerId=/);
  assert.match(messagingSrc, /scopedChannelTitle=/);

  assert.match(browserSrc, /embedded\?:\s*boolean/);
  assert.match(browserSrc, /scopedWorkerId\?:\s*string\s*\|\s*null/);
  assert.match(browserSrc, /onClosePane\?:/);
  assert.match(browserSrc, /\/api\/browser\/sessions/);
  assert.match(browserSrc, /live-view/);
  assert.match(browserSrc, /interventions/);
  assert.match(browserSrc, /failover/);

  assert.match(appSrc, /initialBrowserSessionId=\{deepLink\.session\}/);
  assert.match(appSrc, /session\s*\?\s*['"]messages['"]/);
});

test('Remote messaging group channel ID helpers preserve grp_ namespace', () => {
  assert.equal(GROUP_CHANNEL_PREFIX, 'grp_');
  assert.equal(isGroupChannelId('grp_release_ops'), true);
  assert.equal(isGroupChannelId('mac-mini-1'), false);
  assert.equal(isGroupChannelId(''), false);
});

test('Remote messaging API enforces group membership for remote workers', async () => {
  const groupRow = {
    group_id: 'grp_ops_1',
    name: 'ops',
    topic: 'Release coordination',
    member_worker_ids: ['mac-mini-invited'],
    created_by: 'owner',
    created_at: '2026-12-16T00:00:00.000Z',
    updated_at: '2026-12-16T00:00:00.000Z',
  };

  const mockFetcher = async (url, init = {}) => {
    const u = new URL(String(url));
    if (u.pathname.includes('/rest/v1/atax_remote_chat_groups')) {
      const groupFilter = u.searchParams.get('group_id');
      if (groupFilter === 'eq.grp_ops_1') {
        return new Response(JSON.stringify([groupRow]), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      return new Response(JSON.stringify([groupRow]), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }
    if (u.pathname.includes('/rest/v1/atax_remote_messages')) {
      if ((init.method || 'GET').toUpperCase() === 'POST') {
        const body = JSON.parse(String(init.body || '{}'));
        return new Response(
          JSON.stringify([
            {
              id: 'msg_test_1',
              worker_id: body.worker_id,
              sender_type: body.sender_type,
              sender_label: body.sender_label,
              body: body.body,
              metadata: body.metadata || {},
              created_at: '2026-12-16T00:01:00.000Z',
            },
          ]),
          { status: 201, headers: { 'content-type': 'application/json' } }
        );
      }
      return new Response(JSON.stringify([]), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }
    return new Response(JSON.stringify([]), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  };

  const env = {
    ATAX_LOCAL_WORKER_TOKEN: 'test-worker-token',
    SUPABASE_URL: 'https://example.supabase.co',
    SUPABASE_SERVICE_ROLE_KEY: 'test-service-role-key-with-more-than-20-chars',
  };

  // Uninvited worker attempting to read a group chat must receive HTTP 403
  const forbiddenReadReq = new Request(
    'https://atax.example/api/remote/messages?workerId=mac-mini-uninvited&groupId=grp_ops_1',
    {
      method: 'GET',
      headers: { Authorization: 'Bearer test-worker-token' },
    }
  );
  const forbiddenReadRes = await handleLocalWorkerRequest(forbiddenReadReq, env, mockFetcher);
  assert.equal(forbiddenReadRes.status, 403);
  const forbiddenReadBody = await forbiddenReadRes.json();
  assert.match(String(forbiddenReadBody.error || ''), /not a member/i);

  // Uninvited worker attempting to post to a group chat must receive HTTP 403
  const forbiddenPostReq = new Request('https://atax.example/api/remote/messages', {
    method: 'POST',
    headers: {
      Authorization: 'Bearer test-worker-token',
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      workerId: 'mac-mini-uninvited',
      groupId: 'grp_ops_1',
      body: 'Unauthorized hello',
    }),
  });
  const forbiddenPostRes = await handleLocalWorkerRequest(forbiddenPostReq, env, mockFetcher);
  assert.equal(forbiddenPostRes.status, 403);

  // Invited worker reading the same group chat succeeds
  const allowedReadReq = new Request(
    'https://atax.example/api/remote/messages?workerId=mac-mini-invited&groupId=grp_ops_1',
    {
      method: 'GET',
      headers: { Authorization: 'Bearer test-worker-token' },
    }
  );
  const allowedReadRes = await handleLocalWorkerRequest(allowedReadReq, env, mockFetcher);
  assert.equal(allowedReadRes.status, 200);
});
