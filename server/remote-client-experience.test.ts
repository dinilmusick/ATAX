import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  buildRemoteAgoraScope,
  isFallbackRemoteDeviceLabel,
  isParticipantGroupForWorker,
  parseAppDeepLink,
  reconcileRemoteApprovalState,
  REMOTE_FORBIDDEN_INTERNAL_TERMS,
  resolveDeviceDisplayName,
} from '../src/utils/remoteClientMode.ts';

const REPO_ROOT = process.cwd();

function readRepoFile(relPath: string): string {
  return fs.readFileSync(path.join(REPO_ROOT, relPath), 'utf8');
}

describe('Remote startup deep-link routing', () => {
  it('starts Remote mode on the same master watch-face as Cloud by default', () => {
    const remoteLink = parseAppDeepLink('?mode=remote&workerId=mac-studio-1&platform=darwin');
    assert.equal(remoteLink.isRemote, true);
    assert.equal(remoteLink.tab, 'master');
    assert.equal(remoteLink.remoteWorkerId, 'mac-studio-1');
    assert.equal(remoteLink.remotePlatform, 'darwin');

    const cloudLink = parseAppDeepLink('');
    assert.equal(cloudLink.isRemote, false);
    assert.equal(cloudLink.tab, 'master');
  });

  it('allows opening the dedicated Remote Worker Device tab only in Remote or localUiUrl contexts', () => {
    const remoteLocal = parseAppDeepLink('?mode=remote&workerId=mac-studio-1&tab=local');
    assert.equal(remoteLocal.tab, 'local');

    const remoteDeviceAlias = parseAppDeepLink('?mode=remote&workerId=mac-studio-1&tab=device');
    assert.equal(remoteDeviceAlias.tab, 'local');

    const cloudLocal = parseAppDeepLink('?tab=local');
    assert.equal(cloudLocal.tab, 'master');
  });

  it('respects explicit tab and browser session deep links', () => {
    assert.equal(parseAppDeepLink('?mode=remote&workerId=w1&tab=agora').tab, 'messages');
    assert.equal(parseAppDeepLink('?session=sess-123').tab, 'messages');
  });
});

describe('Remote Agora scoping (Cloud + participant groups only)', () => {
  const sampleGroups = [
    { groupId: 'grp-alpha', name: 'Release Ops', memberWorkerIds: ['mac-studio-1', 'linux-1'] },
    { groupId: 'grp-beta', name: 'Other Team', memberWorkerIds: ['linux-1', 'win-2'] },
    { groupId: 'grp-gamma', name: 'Solo Mac', memberWorkerIds: ['mac-studio-1'] },
  ];

  it('scopes Remote Agora to single ATAVerse Cloud direct channel and participant groups only', () => {
    const scope = buildRemoteAgoraScope({
      isRemote: true,
      remoteWorkerId: 'mac-studio-1',
      groups: sampleGroups,
    });

    assert.equal(scope.shouldFetchFleetWorkers, false);
    assert.equal(scope.canManageGroups, false);
    assert.equal(scope.cloudChannelId, 'mac-studio-1');
    assert.deepEqual(
      scope.visibleGroups.map((g) => g.groupId),
      ['grp-alpha', 'grp-gamma'],
    );
  });

  it('leaks zero groups when Remote worker identity is absent', () => {
    const scope = buildRemoteAgoraScope({
      isRemote: true,
      remoteWorkerId: null,
      groups: sampleGroups,
    });

    assert.equal(scope.shouldFetchFleetWorkers, false);
    assert.equal(scope.canManageGroups, false);
    assert.equal(scope.cloudChannelId, null);
    assert.deepEqual(scope.visibleGroups, []);
  });

  it('preserves full fleet and group management capabilities in Cloud mode', () => {
    const scope = buildRemoteAgoraScope({
      isRemote: false,
      remoteWorkerId: null,
      groups: sampleGroups,
    });

    assert.equal(scope.shouldFetchFleetWorkers, true);
    assert.equal(scope.canManageGroups, true);
    assert.equal(scope.cloudChannelId, null);
    assert.equal(scope.visibleGroups.length, 3);
  });

  it('matches group membership strictly by worker identity', () => {
    assert.equal(isParticipantGroupForWorker(sampleGroups[0], 'mac-studio-1'), true);
    assert.equal(isParticipantGroupForWorker(sampleGroups[1], 'mac-studio-1'), false);
    assert.equal(isParticipantGroupForWorker(sampleGroups[0], ''), false);
  });
});

describe('Remote Worker Device identity and approval state reconciliation', () => {
  it('identifies "ataverse-remote" as a fallback client label rather than a real device name', () => {
    assert.equal(isFallbackRemoteDeviceLabel('ataverse-remote'), true);
    assert.equal(isFallbackRemoteDeviceLabel('ATAVERSE-REMOTE'), true);
    assert.equal(isFallbackRemoteDeviceLabel("Dinil's MacBook Pro"), false);

    assert.equal(
      resolveDeviceDisplayName({
        deviceLabel: 'ataverse-remote',
        hostname: 'dinil-macbook.local',
        workerId: 'macos-dinil-1',
      }),
      'dinil-macbook.local',
    );
    assert.equal(
      resolveDeviceDisplayName({
        deviceLabel: 'ataverse-remote',
        workerId: 'macos-dinil-1',
      }),
      'macos-dinil-1',
    );
  });

  it('reconciles backend approval records so approved devices never display "Not requested"', () => {
    assert.equal(
      reconcileRemoteApprovalState({
        remoteAuthStatus: { found: true, approved: true, status: 'approved' },
      }).status,
      'approved',
    );

    assert.equal(
      reconcileRemoteApprovalState({
        remoteAuthStatus: { found: false, approved: false, status: 'not_requested' },
        mcpAuthorized: true,
      }).status,
      'approved',
    );

    assert.equal(
      reconcileRemoteApprovalState({
        remoteAuthStatus: { found: false, approved: false, status: 'not_requested' },
        pairedDevice: { workerId: 'macos-1', online: true, revokedAt: null },
      }).status,
      'approved',
    );

    assert.equal(
      reconcileRemoteApprovalState({
        pendingEnrollment: { sessionId: 'enr-1', workerId: 'macos-1', status: 'pending' },
      }).status,
      'pending',
    );

    assert.equal(
      reconcileRemoteApprovalState({
        remoteAuthStatus: { found: true, approved: false, status: 'denied' },
      }).status,
      'denied',
    );

    assert.equal(
      reconcileRemoteApprovalState({
        pairedDevice: { workerId: 'macos-1', revokedAt: '2027-01-01T00:00:00Z' },
      }).status,
      'revoked',
    );

    assert.equal(reconcileRemoteApprovalState({}).status, 'not_requested');
  });
});

describe('Remote-vs-Cloud UI, tab isolation, and authorization contracts', () => {
  it('mounts RemoteWorkerDeviceView strictly inside the dedicated local tab (no global overlay)', () => {
    const appSrc = readRepoFile('src/App.tsx');
    assert.ok(appSrc.includes('parseAppDeepLink'), 'App.tsx must use parseAppDeepLink');
    assert.ok(!appSrc.includes("isRemote\n          ? 'messages'"), 'Remote startup must not default to messages');

    const deviceRenderMatches = appSrc.match(/<RemoteWorkerDeviceView\b/g) || [];
    assert.equal(deviceRenderMatches.length, 1, 'RemoteWorkerDeviceView must mount only once');
    assert.ok(
      appSrc.includes("{activeTab === 'local' && (\n          <RemoteWorkerDeviceView"),
      'RemoteWorkerDeviceView must be gated exclusively on activeTab === local',
    );
    assert.ok(appSrc.includes('isRemote={deepLink.isRemote}'), 'App.tsx must pass isRemote to child views');
    assert.ok(
      appSrc.includes('remoteWorkerId={deepLink.remoteWorkerId}'),
      'App.tsx must pass remoteWorkerId to child views',
    );
  });

  it('labels all required fields in RemoteWorkerDeviceView without internal jargon', () => {
    const deviceSrc = readRepoFile('src/components/RemoteWorkerDeviceView.tsx');
    for (const label of [
      'Device Name',
      'Device Identity',
      'Remote Identity',
      'Approval Email',
      'Approval Status',
      'Connection State',
    ]) {
      assert.ok(deviceSrc.includes(label), `RemoteWorkerDeviceView must display label "${label}"`);
    }

    const lower = deviceSrc.toLowerCase();
    for (const forbidden of REMOTE_FORBIDDEN_INTERNAL_TERMS) {
      assert.equal(
        lower.includes(forbidden),
        false,
        `RemoteWorkerDeviceView must not expose internal term "${forbidden}"`,
      );
    }
  });

  it('gates fleet registry, online counter, and group creation/management in RemoteMessagingView', () => {
    const agoraSrc = readRepoFile('src/components/RemoteMessagingView.tsx');
    assert.ok(agoraSrc.includes('buildRemoteAgoraScope'), 'RemoteMessagingView must use buildRemoteAgoraScope');
    assert.ok(
      agoraSrc.includes("data-testid': 'remote-chat-cloud'"),
      'RemoteMessagingView must render a dedicated ATAVerse Cloud direct conversation node',
    );
    assert.ok(
      agoraSrc.includes('/api/substrate/remote-chat-groups?workerId='),
      'RemoteMessagingView must scope group retrieval by remote worker identity',
    );
    assert.ok(
      agoraSrc.includes('{!isRemote && (\n              <span\n                data-testid="agora-online-count"'),
      'RemoteMessagingView must hide the online fleet counter in Remote mode',
    );
    assert.ok(
      agoraSrc.includes('{canManageGroups && (\n              <button'),
      'RemoteMessagingView must hide the New Group Chat button in Remote mode',
    );
  });

  it('prevents fleet worker leakage and internal Supabase copy in MasterNotificationStack', () => {
    const notifSrc = readRepoFile('src/components/MasterNotificationStack.tsx');
    assert.ok(
      notifSrc.includes('isRemote\n          ? Promise.resolve(null)\n          : fetch(\'/api/substrate/remote-compute-environments\''),
      'MasterNotificationStack must not fetch global fleet workers in Remote mode',
    );
    assert.equal(
      notifSrc.includes('Set Supabase credentials'),
      false,
      'MasterNotificationStack must not expose internal Supabase credential copy',
    );
  });

  it('keeps group creation operator-only on backend routes while supporting workerId group scoping', () => {
    const serverSrc = readRepoFile('server.ts');
    assert.ok(
      serverSrc.includes("typeof req.query.workerId === 'string'"),
      'GET /api/substrate/remote-chat-groups must accept workerId scoping',
    );
    assert.ok(
      serverSrc.includes("app.post('/api/substrate/remote-chat-groups', async (req, res) => {\n  if (!(await requireOperatorMutation(req, res))) return;"),
      'POST /api/substrate/remote-chat-groups must retain operator mutation authorization',
    );

    const localRoutesSrc = readRepoFile('tools/atax-mcp/local-worker-routes.mjs');
    assert.equal(
      localRoutesSrc.includes("method === 'POST' && pathname === '/api/local-workers/chat-groups'"),
      false,
      'Remote worker routes must not expose unauthorized group creation',
    );
  });
});
