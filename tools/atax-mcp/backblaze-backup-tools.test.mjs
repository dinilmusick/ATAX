import test from 'node:test';
import assert from 'node:assert/strict';
import { loadMcpRuntimeConfig } from './ledger-config.mjs';
import { discoverProviderIdentity } from './provider-identity.mjs';
import {
  backblazeBackupTools,
  backupGithubAccountToB2,
  getGithubB2BackupStatus,
} from './backblaze-backup-tools.mjs';

const OWNER_PRINCIPAL = { id: 'owner-1', authMethod: 'jwt', scopes: ['atax:read', 'atax:write'] };

test('ledger-config hydrates backblaze_b2 key, key_id, and metadata', async () => {
  const fakeDb = {
    async rpc(name) {
      assert.equal(name, 'atax_mcp_runtime_config_v1');
      return {
        settings: { MCP_ATAX_OWNER_JWT_SUBJECT: 'owner-1' },
        accounts: [
          {
            provider: 'backblaze_b2',
            alias: 'TODADJP',
            token: 'K003secretApplicationKeyValue12345',
            accountId: '00364f88d7906d10000000002',
            metadata: { s3_endpoint: 's3.eu-central-003.backblazeb2.com' },
          },
        ],
      };
    },
  };
  const resolved = await loadMcpRuntimeConfig({ __bypassConfigCache: true }, async () => fakeDb);
  assert.equal(resolved.BACKBLAZE_B2_TOKEN_TODADJP, 'K003secretApplicationKeyValue12345');
  assert.equal(resolved.BACKBLAZE_B2_KEY_ID_TODADJP, '00364f88d7906d10000000002');
  assert.deepEqual(JSON.parse(resolved.BACKBLAZE_B2_METADATA_TODADJP), {
    s3_endpoint: 's3.eu-central-003.backblazeb2.com',
  });
});

test('discoverProviderIdentity verifies backblaze_b2 using Basic auth', async () => {
  const fetcher = async (url, init) => {
    assert.equal(url, 'https://api.backblazeb2.com/b2api/v3/b2_authorize_account');
    assert.ok(String(init.headers.authorization || '').startsWith('Basic '));
    return Response.json({
      accountId: '64f88d7906d1',
      authorizationToken: '4_003_auth_token',
      apiInfo: {
        storageApi: {
          apiUrl: 'https://api003.backblazeb2.com',
          downloadUrl: 'https://f003.backblazeb2.com',
          allowed: { bucketName: 'atax-backups', bucketId: 'bkt_1' },
        },
      },
    });
  };
  const res = await discoverProviderIdentity(
    {
      provider: 'backblaze_b2',
      alias: 'TODADJP',
      accountId: '00364f88d7906d10000000002',
      token: 'K003secretKey',
      metadata: {},
    },
    fetcher
  );
  assert.equal(res.ok, true);
  assert.equal(res.authVerified, true);
  assert.match(res.summary, /64f88d7906d1/);
});

test('backupGithubAccountToB2 backs up into per-account folder, skips FMRL and unchanged repos, and writes manifest', async () => {
  const env = {
    MCP_ATAX_OWNER_JWT_SUBJECT: 'owner-1',
    GH_KEY_DINILMUSICK: 'ghp_testtoken1234567890',
    BACKBLAZE_B2_KEY_TODADJP: 'K003secretApplicationKeyValue12345',
    BACKBLAZE_B2_KEY_ID_TODADJP: '00364f88d7906d10000000002',
    BACKBLAZE_B2_METADATA_TODADJP: JSON.stringify({ s3_endpoint: 's3.eu-central-003.backblazeb2.com' }),
  };

  const stored = new Map();
  let uploadCount = 0;

  const fetcher = async (url, init = {}) => {
    if (url.startsWith('https://api.github.com/user/repos')) {
      return Response.json([
        { name: 'ATAX', full_name: 'dinilmusick/ATAX', private: true, default_branch: 'main', owner: { login: 'dinilmusick' } },
        { name: 'FMRL-POOL-DINILMUSICK-1234', full_name: 'dinilmusick/FMRL-POOL-DINILMUSICK-1234', private: false, default_branch: 'main', owner: { login: 'dinilmusick' } },
      ]);
    }
    if (url === 'https://api.github.com/repos/dinilmusick/ATAX/commits/main') {
      return Response.json({ sha: 'abcdef1234567890abcdef1234567890abcdef12' });
    }
    if (url === 'https://api.github.com/repos/dinilmusick/ATAX/tarball/abcdef1234567890abcdef1234567890abcdef12') {
      return new Response(new Uint8Array([31, 139, 8, 0, 1, 2, 3, 4]), {
        status: 200,
        headers: { 'content-type': 'application/gzip' },
      });
    }
    if (url === 'https://api.backblazeb2.com/b2api/v3/b2_authorize_account') {
      return Response.json({
        accountId: '64f88d7906d1',
        authorizationToken: 'auth_tok',
        apiInfo: {
          storageApi: {
            apiUrl: 'https://api003.backblazeb2.com',
            downloadUrl: 'https://f003.backblazeb2.com',
            allowed: { capabilities: ['listBuckets', 'writeBuckets', 'readFiles', 'writeFiles'] },
          },
        },
      });
    }
    if (url === 'https://api003.backblazeb2.com/b2api/v3/b2_list_buckets') {
      return Response.json({
        buckets: [{ bucketId: 'bkt_1', bucketName: 'atax-github-backups', bucketType: 'allPrivate' }],
      });
    }
    if (url === 'https://api003.backblazeb2.com/b2api/v3/b2_get_upload_url') {
      return Response.json({ uploadUrl: 'https://pod003.backblazeb2.com/upload', authorizationToken: 'up_tok' });
    }
    if (url === 'https://pod003.backblazeb2.com/upload') {
      uploadCount += 1;
      const fileName = decodeURIComponent(init.headers['X-Bz-File-Name']);
      assert.ok(init.headers['X-Bz-Content-Sha1'].length === 40);
      stored.set(fileName, init.body);
      return Response.json({
        fileId: `file_${uploadCount}`,
        fileName,
        contentLength: init.body.byteLength,
        contentSha1: init.headers['X-Bz-Content-Sha1'],
      });
    }
    if (url.startsWith('https://f003.backblazeb2.com/file/atax-github-backups/')) {
      const key = decodeURIComponent(url.replace('https://f003.backblazeb2.com/file/atax-github-backups/', ''));
      if (!stored.has(key)) return new Response('not found', { status: 404 });
      return new Response(stored.get(key), { status: 200, headers: { 'content-type': 'application/json' } });
    }
    throw new Error(`Unexpected URL: ${url}`);
  };

  // First run: uploads ATAX tarball + manifest (skips FMRL-POOL-*)
  const first = await backupGithubAccountToB2({ github_account: 'DINILMUSICK' }, env, OWNER_PRINCIPAL, fetcher);
  assert.equal(first.ok, true);
  assert.equal(first.folder, 'DINILMUSICK/');
  assert.equal(first.counts.backed_up, 1);
  assert.equal(first.backed_up[0].b2_path, 'DINILMUSICK/ATAX/main-abcdef123456.tar.gz');
  assert.equal(stored.has('DINILMUSICK/manifest.json'), true);

  // Second run: skips unchanged commit SHA without re-uploading
  const second = await backupGithubAccountToB2({ github_account: 'DINILMUSICK' }, env, OWNER_PRINCIPAL, fetcher);
  assert.equal(second.ok, true);
  assert.equal(second.counts.backed_up, 0);
  assert.equal(second.counts.skipped_unchanged, 1);

  // Status endpoint reads manifest
  const status = await getGithubB2BackupStatus({}, env, OWNER_PRINCIPAL, fetcher);
  assert.equal(status.ok, true);
  assert.equal(status.accounts[0].github_account, 'DINILMUSICK');
  assert.equal(status.accounts[0].repository_count, 1);
});

test('backupGithubAccountToB2 handles suspended 403 GitHub account gracefully', async () => {
  const env = {
    MCP_ATAX_OWNER_JWT_SUBJECT: 'owner-1',
    GH_KEY_DEXTRO1N1LAEVO: 'ghp_suspendedtoken123456',
    BACKBLAZE_B2_KEY_TODADJP: 'K003secretApplicationKeyValue12345',
    BACKBLAZE_B2_KEY_ID_TODADJP: '00364f88d7906d10000000002',
  };
  const fetcher = async (url) => {
    if (url.startsWith('https://api.github.com/user/repos')) {
      return Response.json({ message: 'Sorry. Your account was suspended.' }, { status: 403 });
    }
    throw new Error(`Unexpected URL: ${url}`);
  };
  const res = await backupGithubAccountToB2({ github_account: 'DEXTRO1N1LAEVO' }, env, OWNER_PRINCIPAL, fetcher);
  assert.equal(res.ok, false);
  assert.equal(res.status, 'account_unavailable');
  assert.equal(res.http_status, 403);
  assert.equal(backblazeBackupTools.length, 4);
});
