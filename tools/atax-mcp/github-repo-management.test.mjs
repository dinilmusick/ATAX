import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createHandler as createRuntimeHandler } from './worker.mjs';
import { ensureTestWorkingBrainSession, createSessionBindingRpcHandler } from './test-session-bootstrap.mjs';
import {
  GithubManagementError,
  listRepositories,
  listRepositoryBranches,
  generateMigrationReadinessReport,
  transferRepository,
  verifyRepositoryTransfer,
  forkRepository,
  verifyRepositoryFork,
} from './github-repo-management.mjs';

const owner = { id: 'owner-1', authMethod: 'shared' };
const outsider = { id: 'outsider', authMethod: 'jwt' };

const baseEnv = {
  MCP_SHARED_SUBJECT: 'owner-1',
  MCP_SHARED_TOKEN_SHA256: 'test-sha',
  MCP_ATAX_OWNER_JWT_SUBJECT: 'oauth-owner',
  GH_KEY_SOURCE_ACCT: 'secret-source-token-111111111111',
  GH_KEY_DEST_ACCT: 'secret-dest-token-222222222222',
};

function jsonRes(body, status = 200, headers = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', ...headers },
  });
}

test('listRepositories returns inventory with full metadata and handles pagination', async () => {
  const seen = [];
  const fetcher = async (url, opts = {}) => {
    seen.push({ url, auth: opts.headers?.authorization });
    if (url === 'https://api.github.com/user') {
      return jsonRes({ login: 'source-user', id: 101, type: 'User' });
    }
    if (url.includes('/user/repos')) {
      const page = new URL(url).searchParams.get('page');
      if (page === '1') {
        return jsonRes(
          [
            {
              id: 5001,
              name: 'alpha',
              full_name: 'source-user/alpha',
              owner: { login: 'source-user', id: 101, type: 'User' },
              private: true,
              visibility: 'private',
              default_branch: 'main',
              archived: false,
              fork: false,
              permissions: { admin: true, maintain: true, push: true, triage: true, pull: true },
              html_url: 'https://github.com/source-user/alpha',
            },
          ],
          200,
          { link: '<https://api.github.com/user/repos?per_page=1&page=2>; rel="next"' }
        );
      }
      if (page === '2') {
        return jsonRes([
          {
            id: 5002,
            name: 'beta',
            full_name: 'source-user/beta',
            owner: { login: 'source-user', id: 101, type: 'User' },
            private: false,
            visibility: 'public',
            default_branch: 'master',
            archived: true,
            fork: true,
            permissions: { admin: false, push: false, pull: true },
            html_url: 'https://github.com/source-user/beta',
          },
        ]);
      }
      return jsonRes([]);
    }
    throw new Error('Unexpected URL: ' + url);
  };

  const singlePage = await listRepositories(
    { account: 'SOURCE_ACCT', per_page: 1, page: 1, all_pages: false },
    null,
    owner,
    { env: baseEnv, fetcher }
  );
  assert.equal(singlePage.count, 1);
  assert.equal(singlePage.has_more, true);
  assert.equal(singlePage.next_page, 2);
  assert.equal(singlePage.repositories[0].id, 5001);
  assert.equal(singlePage.repositories[0].owner_id, 101);
  assert.equal(singlePage.repositories[0].visibility, 'private');
  assert.equal(singlePage.repositories[0].permissions.admin, true);

  const allPages = await listRepositories(
    { account: 'SOURCE_ACCT', per_page: 1, page: 1, all_pages: true },
    null,
    owner,
    { env: baseEnv, fetcher }
  );
  assert.equal(allPages.count, 2);
  assert.equal(allPages.pages_fetched, 2);
  assert.equal(allPages.has_more, false);
  assert.equal(allPages.repositories[1].archived, true);
  assert.equal(allPages.repositories[1].fork, true);
  assert.ok(seen.every((s) => s.auth === 'Bearer secret-source-token-111111111111'));
  assert.ok(!JSON.stringify(allPages).includes('secret-source-token'));
});

test('listRepositoryBranches returns branches and repository config', async () => {
  const fetcher = async (url) => {
    if (url === 'https://api.github.com/user') return jsonRes({ login: 'source-user', id: 101, type: 'User' });
    if (url === 'https://api.github.com/repos/source-user/alpha') {
      return jsonRes({
        id: 5001,
        name: 'alpha',
        full_name: 'source-user/alpha',
        owner: { login: 'source-user', id: 101, type: 'User' },
        private: true,
        default_branch: 'main',
        allow_squash_merge: true,
        delete_branch_on_merge: true,
        has_pages: true,
        topics: ['atax'],
      });
    }
    if (url.includes('/branches?per_page=100')) {
      return jsonRes([
        { name: 'main', protected: true, commit: { sha: 'a'.repeat(40) } },
        { name: 'feat/x', protected: false, commit: { sha: 'b'.repeat(40) } },
      ]);
    }
    throw new Error('Unexpected URL: ' + url);
  };

  const res = await listRepositoryBranches(
    { account: 'SOURCE_ACCT', repository: 'source-user/alpha' },
    null,
    owner,
    { env: baseEnv, fetcher }
  );
  assert.equal(res.branch_count, 2);
  assert.equal(res.branches[0].protected, true);
  assert.equal(res.configuration.delete_branch_on_merge, true);
  assert.deepEqual(res.configuration.topics, ['atax']);
});

test('generateMigrationReadinessReport inspects settings, detects source-owner refs, and isolates secrets', async () => {
  const workflowYaml = [
    'name: CI',
    'on: [push]',
    'jobs:',
    '  build:',
    '    if: github.repository_owner == "source-user"',
    '    steps:',
    '      - uses: source-user/shared-action@v1',
    '      - run: echo "${{ secrets.DEPLOY_KEY }}" "${{ vars.PUBLIC_ENV }}"',
  ].join('\n');

  const fetcher = async (url) => {
    if (url === 'https://api.github.com/user') return jsonRes({ login: 'source-user', id: 101, type: 'User' });
    if (url === 'https://api.github.com/repos/source-user/alpha') {
      return jsonRes({
        id: 5001,
        name: 'alpha',
        full_name: 'source-user/alpha',
        owner: { login: 'source-user', id: 101, type: 'User' },
        private: true,
        default_branch: 'main',
        permissions: { admin: true, push: true, pull: true },
      });
    }
    if (url.includes('/branches?per_page=100')) return jsonRes([{ name: 'main', protected: true, commit: { sha: 'a'.repeat(40) } }]);
    if (url.includes('/branches/main/protection')) return jsonRes({ enforce_admins: { enabled: true }, required_status_checks: { contexts: ['test'] } });
    if (url.includes('/rulesets')) return jsonRes([{ id: 1, name: 'protect-main', enforcement: 'active', target: 'branch' }]);
    if (url.includes('/collaborators')) return jsonRes([{ login: 'collab-1', id: 202, role_name: 'write' }]);
    if (url.includes('/teams')) return jsonRes([], 404);
    if (url.includes('/hooks')) return jsonRes([{ id: 9, name: 'web', active: true, events: ['push'], config: { url: 'https://ci.example/hook', secret: 'SUPER_WEBHOOK_SECRET_DO_NOT_LEAK' } }]);
    if (url.includes('/keys')) return jsonRes([{ id: 7, title: 'deploy-ro', read_only: true, verified: true, key: 'ssh-ed25519 AAAA_RAW_KEY' }]);
    if (url.includes('/environments')) return jsonRes({ environments: [{ id: 3, name: 'production', protection_rules: [{ id: 1 }] }] });
    if (url.includes('/pages')) return jsonRes({ html_url: 'https://source-user.github.io/alpha', cname: 'alpha.example.com', build_type: 'workflow' });
    if (url.includes('/actions/secrets')) return jsonRes({ secrets: [{ name: 'DEPLOY_KEY', created_at: '2026-01-01T00:00:00Z' }] });
    if (url.includes('/actions/variables')) return jsonRes({ variables: [{ name: 'PUBLIC_ENV', value: 'prod' }] });
    if (url.includes('/actions/workflows')) return jsonRes({ workflows: [{ id: 11, name: 'CI', path: '.github/workflows/ci.yml', state: 'active' }] });
    if (url.includes('/contents/.github/workflows/ci.yml')) {
      return jsonRes({ type: 'file', encoding: 'base64', content: Buffer.from(workflowYaml, 'utf8').toString('base64') });
    }
    throw new Error('Unexpected URL: ' + url);
  };

  const report = await generateMigrationReadinessReport(
    { account: 'SOURCE_ACCT', repository: 'source-user/alpha' },
    null,
    owner,
    { env: baseEnv, fetcher }
  );

  assert.equal(report.transfer_eligible, true);
  assert.equal(report.inspection.default_branch_protection.enabled, true);
  assert.equal(report.inspection.rulesets.length, 1);
  assert.equal(report.inspection.source_owner_references.length, 2);
  assert.deepEqual(report.inspection.secrets_and_variables.repository_secrets.map((s) => s.name), ['DEPLOY_KEY']);
  assert.deepEqual(report.inspection.secrets_and_variables.workflow_referenced_secrets, ['DEPLOY_KEY']);
  assert.deepEqual(report.inspection.secrets_and_variables.workflow_referenced_variables, ['PUBLIC_ENV']);
  assert.equal(report.inspection.github_pages.cname, 'alpha.example.com');
  assert.ok(report.preserved_by_github.length > 0);
  assert.ok(report.must_recreate_or_verify.some((x) => x.includes('source-owner')));
  const serialized = JSON.stringify(report);
  assert.ok(!serialized.includes('SUPER_WEBHOOK_SECRET_DO_NOT_LEAK'));
  assert.ok(!serialized.includes('AAAA_RAW_KEY'));
  assert.ok(!serialized.includes('secret-source-token'));
});

test('transferRepository enforces allowlist, distinct accounts, permission, and org policy', async () => {
  const fetcher = async (url, opts = {}) => {
    const auth = opts.headers?.authorization;
    if (url === 'https://api.github.com/user') {
      if (auth.includes('source-token')) return jsonRes({ login: 'source-user', id: 101, type: 'User' });
      return jsonRes({ login: 'dest-user', id: 202, type: 'User' });
    }
    if (url === 'https://api.github.com/repos/org-owner/org-repo') {
      return jsonRes({
        id: 7001,
        name: 'org-repo',
        full_name: 'org-owner/org-repo',
        owner: { login: 'org-owner', id: 999, type: 'Organization' },
        private: true,
        default_branch: 'main',
        permissions: { admin: true, push: true, pull: true },
      });
    }
    if (url === 'https://api.github.com/repos/org-owner/org-repo/transfer' && opts.method === 'POST') {
      return jsonRes({ message: 'Organization policy prohibits repository transfers' }, 403);
    }
    if (url === 'https://api.github.com/repos/source-user/no-admin') {
      return jsonRes({
        id: 7002,
        name: 'no-admin',
        full_name: 'source-user/no-admin',
        owner: { login: 'source-user', id: 101, type: 'User' },
        private: true,
        permissions: { admin: false, push: true, pull: true },
      });
    }
    throw new Error('Unexpected URL: ' + url);
  };

  await assert.rejects(
    transferRepository(
      {
        repository: 'source-user/unlisted',
        source_account: 'SOURCE_ACCT',
        destination_account: 'DEST_ACCT',
        allowlist: ['source-user/alpha'],
      },
      null,
      owner,
      { env: baseEnv, fetcher }
    ),
    (err) => err instanceof GithubManagementError && err.code === 'ALLOWLIST_VIOLATION'
  );

  await assert.rejects(
    transferRepository(
      {
        repository: 'source-user/alpha',
        source_account: 'SOURCE_ACCT',
        destination_account: 'DEST_ACCT',
        allowlist: ['source-user/alpha'],
      },
      null,
      outsider,
      { env: baseEnv, fetcher }
    ),
    /not authorized/
  );

  await assert.rejects(
    transferRepository(
      {
        repository: 'source-user/alpha',
        source_account: 'SOURCE_ACCT',
        destination_account: 'SOURCE_ACCT',
        allowlist: ['source-user/alpha'],
      },
      null,
      owner,
      { env: baseEnv, fetcher }
    ),
    (err) => err instanceof GithubManagementError && err.code === 'IDENTICAL_ACCOUNTS'
  );

  await assert.rejects(
    transferRepository(
      {
        repository: 'source-user/no-admin',
        source_account: 'SOURCE_ACCT',
        destination_account: 'DEST_ACCT',
        allowlist: ['source-user/no-admin'],
      },
      null,
      owner,
      { env: baseEnv, fetcher }
    ),
    (err) => err instanceof GithubManagementError && err.code === 'PERMISSION_DENIED'
  );

  await assert.rejects(
    transferRepository(
      {
        repository: 'org-owner/org-repo',
        source_account: 'SOURCE_ACCT',
        destination_account: 'DEST_ACCT',
        allowlist: ['org-owner/org-repo'],
      },
      null,
      owner,
      { env: baseEnv, fetcher }
    ),
    (err) => err instanceof GithubManagementError && err.code === 'ORG_TRANSFER_UNAUTHORIZED'
  );

  await assert.rejects(
    transferRepository(
      {
        repository: 'org-owner/org-repo',
        source_account: 'SOURCE_ACCT',
        destination_account: 'DEST_ACCT',
        allowlist: ['org-owner/org-repo'],
        allow_org_transfer: true,
      },
      null,
      owner,
      { env: baseEnv, fetcher }
    ),
    (err) => err instanceof GithubManagementError && err.code === 'ORG_POLICY_RESTRICTED'
  );
});

test('transferRepository initiates, accepts invitation, verifies destination ownership & private visibility, and is idempotent', async () => {
  let state = 'at_source';
  let transferCalls = 0;

  const fetcher = async (url, opts = {}) => {
    const auth = opts.headers?.authorization || '';
    const isSource = auth.includes('source-token');
    const isDest = auth.includes('dest-token');

    if (url === 'https://api.github.com/user') {
      if (isSource) return jsonRes({ login: 'source-user', id: 101, type: 'User' });
      if (isDest) return jsonRes({ login: 'dest-user', id: 202, type: 'User' });
    }
    if (url === 'https://api.github.com/repos/source-user/private-app' && (!opts.method || opts.method === 'GET')) {
      if (state === 'at_source') {
        return jsonRes({
          id: 8888,
          name: 'private-app',
          full_name: 'source-user/private-app',
          owner: { login: 'source-user', id: 101, type: 'User' },
          private: true,
          visibility: 'private',
          default_branch: 'main',
          permissions: { admin: true, push: true, pull: true },
        });
      }
      return jsonRes({ message: 'Not Found' }, 404);
    }
    if (url === 'https://api.github.com/repos/source-user/private-app/transfer' && opts.method === 'POST') {
      assert.ok(isSource, 'Transfer must be initiated with source token');
      const body = JSON.parse(opts.body);
      assert.equal(body.new_owner, 'dest-user');
      transferCalls += 1;
      state = 'pending_invite';
      return jsonRes({ id: 8888, name: 'private-app', full_name: 'source-user/private-app', owner: { login: 'source-user', id: 101 } }, 202);
    }
    if (url === 'https://api.github.com/user/repository_invitations' && (!opts.method || opts.method === 'GET')) {
      assert.ok(isDest, 'Invitation check must use destination token');
      if (state === 'pending_invite') {
        return jsonRes([{ id: 42, repository: { name: 'private-app' }, inviter: { login: 'source-user' } }]);
      }
      return jsonRes([]);
    }
    if (url === 'https://api.github.com/user/repository_invitations/42' && opts.method === 'PATCH') {
      assert.ok(isDest, 'Invitation acceptance must use destination token');
      state = 'at_dest';
      return new Response(null, { status: 204 });
    }
    if (url === 'https://api.github.com/repos/dest-user/private-app' && (!opts.method || opts.method === 'GET')) {
      assert.ok(isDest, 'Destination verification must use destination token');
      if (state === 'at_dest') {
        return jsonRes({
          id: 8888,
          name: 'private-app',
          full_name: 'dest-user/private-app',
          owner: { login: 'dest-user', id: 202, type: 'User' },
          private: true,
          visibility: 'private',
          default_branch: 'main',
          permissions: { admin: true, push: true, pull: true },
        });
      }
      return jsonRes({ message: 'Not Found' }, 404);
    }
    throw new Error(`Unexpected ${opts.method || 'GET'} ${url}`);
  };

  const initiated = await transferRepository(
    {
      repository: 'source-user/private-app',
      source_account: 'SOURCE_ACCT',
      destination_account: 'DEST_ACCT',
      allowlist: ['source-user/private-app'],
      verify_immediately: false,
    },
    null,
    owner,
    { env: baseEnv, fetcher }
  );
  assert.equal(initiated.status, 'pending_acceptance');
  assert.equal(transferCalls, 1);

  const verified = await verifyRepositoryTransfer(
    {
      repository: 'source-user/private-app',
      source_account: 'SOURCE_ACCT',
      destination_account: 'DEST_ACCT',
      expected_repo_id: 8888,
      expected_visibility: 'private',
    },
    null,
    owner,
    { env: baseEnv, fetcher }
  );
  assert.equal(verified.status, 'verified');
  assert.equal(verified.verified, true);
  assert.equal(verified.invitation_accepted, true);
  assert.equal(verified.repository.owner, 'dest-user');
  assert.equal(verified.repository.visibility, 'private');
  assert.equal(verified.repository.private, true);

  const repeated = await transferRepository(
    {
      repository: 'source-user/private-app',
      source_account: 'SOURCE_ACCT',
      destination_account: 'DEST_ACCT',
      allowlist: ['source-user/private-app'],
    },
    null,
    owner,
    { env: baseEnv, fetcher }
  );
  assert.equal(repeated.status, 'already_transferred');
  assert.equal(repeated.already_at_destination, true);
  assert.equal(repeated.verified, true);
  assert.equal(transferCalls, 1);
  assert.ok(!JSON.stringify({ initiated, verified, repeated }).includes('secret-'));
});

test('verifyRepositoryTransfer rejects wrong destination and visibility mismatch', async () => {
  const fetcher = async (url, opts = {}) => {
    const auth = opts.headers?.authorization || '';
    if (url === 'https://api.github.com/user') {
      return auth.includes('source-token')
        ? jsonRes({ login: 'source-user', id: 101, type: 'User' })
        : jsonRes({ login: 'dest-user', id: 202, type: 'User' });
    }
    if (url === 'https://api.github.com/user/repository_invitations') return jsonRes([]);
    if (url === 'https://api.github.com/repos/dest-user/wrong-owner') {
      return jsonRes({ id: 9001, name: 'wrong-owner', full_name: 'other-user/wrong-owner', owner: { login: 'other-user', id: 303 }, private: true, visibility: 'private' });
    }
    if (url === 'https://api.github.com/repos/dest-user/vis-changed') {
      return jsonRes({ id: 9002, name: 'vis-changed', full_name: 'dest-user/vis-changed', owner: { login: 'dest-user', id: 202 }, private: false, visibility: 'public' });
    }
    throw new Error('Unexpected URL: ' + url);
  };

  await assert.rejects(
    verifyRepositoryTransfer(
      { repository: 'source-user/wrong-owner', source_account: 'SOURCE_ACCT', destination_account: 'DEST_ACCT' },
      null,
      owner,
      { env: baseEnv, fetcher }
    ),
    (err) => err instanceof GithubManagementError && err.code === 'WRONG_DESTINATION'
  );

  await assert.rejects(
    verifyRepositoryTransfer(
      { repository: 'source-user/vis-changed', source_account: 'SOURCE_ACCT', destination_account: 'DEST_ACCT', expected_visibility: 'private' },
      null,
      owner,
      { env: baseEnv, fetcher }
    ),
    (err) => err instanceof GithubManagementError && err.code === 'VISIBILITY_MISMATCH'
  );
});

test('MCP worker exposes new GitHub management tools with proper scope gating and secret scrubbing', async () => {
  const mcpToken = 'mcp-test-token-999999999999';
  const mcpSha = createHash('sha256').update(mcpToken).digest('hex');
  const mcpEnv = {
    ...baseEnv,
    MCP_SHARED_TOKEN_SHA256: mcpSha,
    MCP_SHARED_SCOPES: 'atax:read atax:github:read',
    MCP_TOOL_SURFACE: 'legacy',
  };
  const fetcher = async (url, opts = {}) => {
    const auth = opts.headers?.authorization || '';
    if (url === 'https://api.github.com/user') {
      return auth.includes('source-token')
        ? jsonRes({ login: 'source-user', id: 101, type: 'User' })
        : jsonRes({ login: 'dest-user', id: 202, type: 'User' });
    }
    if (url.includes('/user/repos')) {
      return jsonRes([{ id: 5001, name: 'alpha', full_name: 'source-user/alpha', owner: { login: 'source-user', id: 101, type: 'User' }, private: true, default_branch: 'main' }]);
    }
    throw new Error('Unexpected URL: ' + url);
  };
  const handleSessionRpc = createSessionBindingRpcHandler();
  const handler = createRuntimeHandler(fetcher, async (e) => ({ ...e, __ledgerDb: { rpc: async (n, p = {}) => { const o = handleSessionRpc(n, p); return o.handled ? o.value : {}; } } }));
  const rpc = async (method, params, scopes = mcpEnv.MCP_SHARED_SCOPES) => {
    const sessionId = 'gh-repo-mgmt-session';
    if (method === 'tools/call') {
      await ensureTestWorkingBrainSession(handler, mcpEnv, { token: mcpToken, sessionId, workspaceName: 'GitHub Repo Mgmt Workspace' });
    }
    const req = new Request('https://atax.example/mcp', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${mcpToken}`, 'Mcp-Session-Id': sessionId },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
    });
    const res = await handler(req, { ...mcpEnv, MCP_SHARED_SCOPES: scopes });
    return res.json();
  };

  const listedTools = (await rpc('tools/list', {})).result.tools.map((t) => t.name);
  assert.ok(listedTools.includes('atax_github_repositories_list'));
  assert.ok(listedTools.includes('atax_github_repository_branches_list'));
  assert.ok(listedTools.includes('atax_github_migration_readiness_report'));
  assert.ok(listedTools.includes('atax_github_repository_transfer_verify'));
  assert.ok(!listedTools.includes('atax_github_repository_transfer'), 'transfer requires atax:github:create');

  const invRes = await rpc('tools/call', { name: 'atax_github_repositories_list', arguments: { account: 'SOURCE_ACCT' } });
  assert.equal(invRes.result.isError, undefined);
  assert.equal(invRes.result.structuredContent.result.repositories[0].full_name, 'source-user/alpha');
  assert.ok(!JSON.stringify(invRes).includes('secret-source-token'));

  const deniedTransfer = await rpc('tools/call', {
    name: 'atax_github_repository_transfer',
    arguments: { repository: 'source-user/alpha', source_account: 'SOURCE_ACCT', destination_account: 'DEST_ACCT', allowlist: ['source-user/alpha'] },
  });
  assert.equal(deniedTransfer.result.isError, true);
});


function forkSourceData() {
  return {
    id: 7101,
    name: 'alpha',
    full_name: 'upstream-owner/alpha',
    owner: { login: 'upstream-owner', id: 701, type: 'User' },
    private: false,
    visibility: 'public',
    default_branch: 'main',
    fork: false,
    html_url: 'https://github.com/upstream-owner/alpha',
  };
}

function forkTargetData() {
  const source = forkSourceData();
  return {
    id: 7202,
    name: 'alpha',
    full_name: 'dest-user/alpha',
    owner: { login: 'dest-user', id: 202, type: 'User' },
    private: false,
    visibility: 'public',
    default_branch: 'main',
    fork: true,
    parent: source,
    source,
    html_url: 'https://github.com/dest-user/alpha',
  };
}

test('forkRepository creates a native fork, polls the asynchronous result, and verifies fork network and head SHAs', async () => {
  let created = false;
  const seen = [];
  const fetcher = async (url, opts = {}) => {
    const method = opts.method || 'GET';
    const auth = opts.headers?.authorization || '';
    seen.push({ url, method, auth });
    if (url === 'https://api.github.com/user') {
      assert.equal(auth, 'Bearer secret-dest-token-222222222222');
      return jsonRes({ login: 'dest-user', id: 202, type: 'User' });
    }
    if (url === 'https://api.github.com/repos/upstream-owner/alpha') {
      return jsonRes(forkSourceData());
    }
    if (url === 'https://api.github.com/repos/dest-user/alpha' && method === 'GET') {
      return created ? jsonRes(forkTargetData()) : jsonRes({ message: 'Not Found' }, 404);
    }
    if (url === 'https://api.github.com/repos/upstream-owner/alpha/forks' && method === 'POST') {
      assert.equal(auth, 'Bearer secret-dest-token-222222222222');
      assert.deepEqual(JSON.parse(opts.body), {});
      created = true;
      return jsonRes({ full_name: 'dest-user/alpha' }, 202);
    }
    if (url === 'https://api.github.com/repos/upstream-owner/alpha/branches/main') {
      return jsonRes({ name: 'main', commit: { sha: 'a'.repeat(40) } });
    }
    if (url === 'https://api.github.com/repos/dest-user/alpha/branches/main') {
      return jsonRes({ name: 'main', commit: { sha: 'a'.repeat(40) } });
    }
    throw new Error(`Unexpected ${method} ${url}`);
  };

  const result = await forkRepository(
    { repository: 'upstream-owner/alpha', account: 'DEST_ACCT', wait_seconds: 1 },
    null,
    owner,
    { env: baseEnv, fetcher }
  );

  assert.equal(result.operation, 'repository_fork');
  assert.equal(result.status, 'forked');
  assert.equal(result.verified, true);
  assert.equal(result.repository.full_name, 'dest-user/alpha');
  assert.equal(result.repository.id, 7202);
  assert.equal(result.parent.full_name, 'upstream-owner/alpha');
  assert.equal(result.fork_network_verified, true);
  assert.equal(result.source_head_sha, 'a'.repeat(40));
  assert.equal(result.fork_head_sha, 'a'.repeat(40));
  assert.equal(result.same_head_as_source, true);
  assert.equal(seen.filter((x) => x.url.endsWith('/forks') && x.method === 'POST').length, 1);
  assert.ok(seen.every((x) => x.auth === 'Bearer secret-dest-token-222222222222'));
  assert.ok(!JSON.stringify(result).includes('secret-dest-token'));
});

test('forkRepository is idempotent for the correct existing fork and rejects a name collision', async () => {
  const alreadyForked = async (url, opts = {}) => {
    const auth = opts.headers?.authorization || '';
    if (url === 'https://api.github.com/user') return jsonRes({ login: 'dest-user', id: 202, type: 'User' });
    if (url === 'https://api.github.com/repos/upstream-owner/alpha') return jsonRes(forkSourceData());
    if (url === 'https://api.github.com/repos/dest-user/alpha') return jsonRes(forkTargetData());
    if (url.endsWith('/branches/main')) return jsonRes({ commit: { sha: 'b'.repeat(40) } });
    throw new Error('Unexpected URL: ' + url + ' ' + auth);
  };

  const result = await forkRepository(
    { repository: 'upstream-owner/alpha', account: 'DEST_ACCT' },
    null,
    owner,
    { env: baseEnv, fetcher: alreadyForked }
  );
  assert.equal(result.status, 'already_forked');
  assert.equal(result.verified, true);

  const collisionFetcher = async (url) => {
    if (url === 'https://api.github.com/user') return jsonRes({ login: 'dest-user', id: 202, type: 'User' });
    if (url === 'https://api.github.com/repos/upstream-owner/alpha') return jsonRes(forkSourceData());
    if (url === 'https://api.github.com/repos/dest-user/alpha') {
      const collision = forkTargetData();
      collision.fork = false;
      delete collision.parent;
      delete collision.source;
      return jsonRes(collision);
    }
    throw new Error('Unexpected URL: ' + url);
  };

  await assert.rejects(
    forkRepository({ repository: 'upstream-owner/alpha', account: 'DEST_ACCT' }, null, owner, {
      env: baseEnv,
      fetcher: collisionFetcher,
    }),
    (err) => err instanceof GithubManagementError && err.code === 'FORK_CONFLICT'
  );
});

test('verifyRepositoryFork returns pending until GitHub exposes the fork and then verifies its parent', async () => {
  let visible = false;
  const fetcher = async (url) => {
    if (url === 'https://api.github.com/user') return jsonRes({ login: 'dest-user', id: 202, type: 'User' });
    if (url === 'https://api.github.com/repos/upstream-owner/alpha') return jsonRes(forkSourceData());
    if (url === 'https://api.github.com/repos/dest-user/alpha') {
      return visible ? jsonRes(forkTargetData()) : jsonRes({ message: 'Not Found' }, 404);
    }
    if (url.endsWith('/branches/main')) return jsonRes({ commit: { sha: 'c'.repeat(40) } });
    throw new Error('Unexpected URL: ' + url);
  };

  const pending = await verifyRepositoryFork(
    { repository: 'upstream-owner/alpha', account: 'DEST_ACCT' },
    null,
    owner,
    { env: baseEnv, fetcher }
  );
  assert.equal(pending.status, 'pending');
  assert.equal(pending.verified, false);
  assert.equal(pending.expected_repository, 'dest-user/alpha');

  visible = true;
  const verified = await verifyRepositoryFork(
    { repository: 'upstream-owner/alpha', account: 'DEST_ACCT' },
    null,
    owner,
    { env: baseEnv, fetcher }
  );
  assert.equal(verified.status, 'verified');
  assert.equal(verified.fork_network_verified, true);
  assert.equal(verified.parent.full_name, 'upstream-owner/alpha');
});

test('MCP fork tool requires github:create, exposes read-only verification, and scrubs account tokens', async () => {
  const mcpToken = 'mcp-fork-test-token-888888888888';
  const mcpSha = createHash('sha256').update(mcpToken).digest('hex');
  const mcpEnv = {
    ...baseEnv,
    MCP_SHARED_TOKEN_SHA256: mcpSha,
    MCP_SHARED_SCOPES: 'atax:read atax:github:read',
    MCP_TOOL_SURFACE: 'legacy',
  };
  let created = false;
  const fetcher = async (url, opts = {}) => {
    const method = opts.method || 'GET';
    const auth = opts.headers?.authorization || '';
    if (url === 'https://api.github.com/user') {
      assert.equal(auth, 'Bearer secret-dest-token-222222222222');
      return jsonRes({ login: 'dest-user', id: 202, type: 'User' });
    }
    if (url === 'https://api.github.com/repos/upstream-owner/alpha') return jsonRes(forkSourceData());
    if (url === 'https://api.github.com/repos/dest-user/alpha' && method === 'GET') {
      return created ? jsonRes(forkTargetData()) : jsonRes({ message: 'Not Found' }, 404);
    }
    if (url === 'https://api.github.com/repos/upstream-owner/alpha/forks' && method === 'POST') {
      created = true;
      return jsonRes({ full_name: 'dest-user/alpha' }, 202);
    }
    if (url.endsWith('/branches/main')) return jsonRes({ commit: { sha: 'd'.repeat(40) } });
    throw new Error(`Unexpected ${method} ${url}`);
  };
  const handleSessionRpc = createSessionBindingRpcHandler();
  const handler = createRuntimeHandler(fetcher, async (e) => ({ ...e, __ledgerDb: { rpc: async (n, p = {}) => { const o = handleSessionRpc(n, p); return o.handled ? o.value : {}; } } }));
  const rpc = async (method, params, scopes = mcpEnv.MCP_SHARED_SCOPES) => {
    const sessionId = 'gh-repo-mgmt-session';
    if (method === 'tools/call') {
      await ensureTestWorkingBrainSession(handler, mcpEnv, { token: mcpToken, sessionId, workspaceName: 'GitHub Repo Mgmt Workspace' });
    }
    const req = new Request('https://atax.example/mcp', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${mcpToken}`, 'Mcp-Session-Id': sessionId },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
    });
    const res = await handler(req, { ...mcpEnv, MCP_SHARED_SCOPES: scopes });
    return res.json();
  };

  const readTools = (await rpc('tools/list', {})).result.tools.map((t) => t.name);
  assert.ok(readTools.includes('atax_github_repository_fork_verify'));
  assert.ok(!readTools.includes('atax_github_repository_fork'));

  const denied = await rpc('tools/call', {
    name: 'atax_github_repository_fork',
    arguments: { repository: 'upstream-owner/alpha', account: 'DEST_ACCT', wait_seconds: 1 },
  });
  assert.equal(denied.result.isError, true);

  const createScopes = 'atax:read atax:github:read atax:github:create';
  const writeTools = (await rpc('tools/list', {}, createScopes)).result.tools.map((t) => t.name);
  assert.ok(writeTools.includes('atax_github_repository_fork'));

  const createdResult = await rpc('tools/call', {
    name: 'atax_github_repository_fork',
    arguments: { repository: 'upstream-owner/alpha', account: 'DEST_ACCT', wait_seconds: 1 },
  }, createScopes);
  assert.equal(createdResult.result.structuredContent.result.verified, true);
  assert.equal(createdResult.result.structuredContent.result.parent.full_name, 'upstream-owner/alpha');
  assert.ok(!JSON.stringify(createdResult).includes('secret-dest-token'));
});


test('forkRepository waits when the fork repository is visible before its default branch propagates', async () => {
  let forkCreated = false;
  let forkBranchChecks = 0;
  const fetcher = async (url, opts = {}) => {
    const method = opts.method || 'GET';
    if (url === 'https://api.github.com/user') return jsonRes({ login: 'dest-user', id: 202, type: 'User' });
    if (url === 'https://api.github.com/repos/upstream-owner/alpha') return jsonRes(forkSourceData());
    if (url === 'https://api.github.com/repos/dest-user/alpha' && method === 'GET') {
      return forkCreated ? jsonRes(forkTargetData()) : jsonRes({ message: 'Not Found' }, 404);
    }
    if (url === 'https://api.github.com/repos/upstream-owner/alpha/forks' && method === 'POST') {
      forkCreated = true;
      return jsonRes({ full_name: 'dest-user/alpha' }, 202);
    }
    if (url === 'https://api.github.com/repos/upstream-owner/alpha/branches/main') {
      return jsonRes({ commit: { sha: 'e'.repeat(40) } });
    }
    if (url === 'https://api.github.com/repos/dest-user/alpha/branches/main') {
      forkBranchChecks += 1;
      if (forkBranchChecks === 1) return jsonRes({ message: 'Branch not ready' }, 404);
      return jsonRes({ commit: { sha: 'e'.repeat(40) } });
    }
    throw new Error(`Unexpected ${method} ${url}`);
  };

  const result = await forkRepository(
    { repository: 'upstream-owner/alpha', account: 'DEST_ACCT', wait_seconds: 2 },
    null,
    owner,
    { env: baseEnv, fetcher }
  );

  assert.equal(result.status, 'forked');
  assert.equal(result.verified, true);
  assert.equal(forkBranchChecks, 2);
  assert.equal(result.fork_network_verified, true);
});
