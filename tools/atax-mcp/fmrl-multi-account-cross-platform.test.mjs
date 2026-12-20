import test from 'node:test';
import assert from 'node:assert/strict';
import { routeCicdExecution } from './gravity-router.mjs';
import { executeCiWithFailover, createCiAllocationState } from './ci-allocator.mjs';
import { ensureGithubFmrlPool, configureGithubFmrlRun, fmrlPoolConstants } from './fmrl-pool.mjs';
import { unifiedTools } from './unified-tools.mjs';
import { githubTools } from './github-tools.mjs';
import { createFmrlAuthorization } from './fmrl-authorization.mjs';

const SHA_40 = '83fb1bd96323442bed71d3a1e871c71a86c2771f';

function findTool(list, name) {
  const t = list.find((item) => item.name === name);
  assert.ok(t, `Tool ${name} must exist`);
  return t;
}

test('routeCicdExecution enforces non-FMRL priority over forceFmrl=true and requires explicit FMRL authorization when non-FMRL is exhausted', () => {
  const accountsWithExternal = [
    { provider: 'circleci', alias: 'TODADJP', enabled: true, health: { ok: true, state: 'healthy' } },
    { provider: 'github', alias: 'SUNILGOVINDA', enabled: true, health: { ok: true, state: 'healthy' } },
    { provider: 'github', alias: 'DINILMUSICK', enabled: true, health: { ok: true, state: 'healthy' } },
  ];
  // Eligible external CI ALWAYS wins over forceFmrl
  const externalWins = routeCicdExecution(accountsWithExternal, {
    capability: 'ci_cd',
    repository: 'dinilsdesktopapps/atax-remote-macos',
    ref: SHA_40,
    visibility: 'private',
    sourceProvider: 'github',
    forceFmrl: true,
    fmrlAccount: 'DINILMUSICK',
  });
  assert.equal(externalWins.tier, 'B_EXTERNAL_CI');
  assert.equal(externalWins.fmrl_used, false);

  // When no non-FMRL option remains, explicit workload-bound approval + host account selection permits DINILMUSICK
  const githubOnly = accountsWithExternal.filter((a) => a.provider === 'github');
  const workload = {
    repository: 'dinilsdesktopapps/atax-remote-macos',
    ref: SHA_40,
    mode: 'direct',
  };
  const fmrlAuthorization = createFmrlAuthorization({
    workload,
    decision: 'approved',
    selectedHostAccount: 'DINILMUSICK',
  });
  const decision = routeCicdExecution(githubOnly, {
    capability: 'ci_cd',
    ...workload,
    visibility: 'private',
    sourceProvider: 'github',
    allowDirectPrivateGithubActions: false,
    forceFmrl: true,
    fmrlAuthorization,
  });
  assert.equal(decision.tier, 'D_FMRL_LAST_RESORT');
  assert.equal(decision.fmrl_used, true);
  assert.equal(decision.selected?.provider, 'github');
  assert.equal(decision.selected?.alias, 'DINILMUSICK');
  assert.equal(decision.fmrl_workspace_account?.alias, 'DINILMUSICK');
});

test('atax_ci_run supports cross-account FMRL on non-MCP_GITHUB_OWNER repo with decoupled fmrl_account + source_account', async () => {
  const secretsWritten = [];
  const dispatches = [];
  const fetcher = async (url, init = {}) => {
    const method = init.method || 'GET';
    if (method === 'GET' && url === 'https://api.github.com/user') {
      assert.equal(init.headers.authorization, 'Bearer tok-dinil');
      return Response.json({ login: 'dinilmusick' });
    }
    if (method === 'POST' && url === 'https://api.github.com/user/repos') {
      assert.equal(init.headers.authorization, 'Bearer tok-dinil');
      const body = JSON.parse(init.body);
      return Response.json({ full_name: `dinilmusick/${body.name}` });
    }
    if (method === 'PUT' && url.includes('/contents/.github/workflows/fmrl-pool.yml')) {
      return Response.json({ content: { path: '.github/workflows/fmrl-pool.yml' } });
    }
    if (method === 'POST' && url.includes('/actions/workflows/fmrl-pool.yml/dispatches')) {
      dispatches.push({ url, auth: init.headers.authorization, body: JSON.parse(init.body) });
      return new Response(null, { status: 204 });
    }
    throw new Error(`Unexpected fetch: ${method} ${url}`);
  };
  const db = {
    rpc: async (name, params) => {
      if (name === 'atax_mcp_capability_usage_list_v1') return [];
      if (name === 'atax_mcp_routing_execution_record_v1') return { ok: true };
      if (name === 'atax_fmrl_pool_lease_v1') return { status: 'missing' };
      if (name === 'atax_fmrl_pool_register_v1') {
        return {
          status: 'active',
          pool_id: 'pool-cross-1',
          repository_full_name: params.repository_full_name_in,
          source_repository: params.source_repository_in,
          expires_at: '2026-12-18T18:00:00Z',
        };
      }
      if (name === 'atax_fmrl_run_register_v1') return { status: 'dispatched', request_id: params.request_id_in };
      throw new Error(`Unexpected RPC: ${name}`);
    },
  };
  const env = {
    MCP_ATAX_OWNER_JWT_SUBJECT: 'owner-1',
    MCP_GITHUB_OWNER: 'dinilmusick',
    GH_KEY_DINILMUSICK: 'tok-dinil',
    GH_KEY_SUNILGOVINDA: 'tok-sunil',
  };
  const principal = { id: 'owner-1', authMethod: 'jwt', scopes: new Set(['atax:write', 'atax:fmrl:execute', 'atax:admin']) };

  const res = await executeCiWithFailover({
    accounts: [
      { provider: 'github', alias: 'DINILMUSICK', enabled: true, health: { ok: true, state: 'healthy' } },
      { provider: 'github', alias: 'SUNILGOVINDA', enabled: true, health: { ok: true, state: 'healthy' } },
    ],
    request: {
      capability: 'ci_cd',
      repository: 'dinilsdesktopapps/atax-remote-macos',
      ref: SHA_40,
      visibility: 'private',
      sourceProvider: 'github',
      allowDirectPrivateGithubActions: false,
      forceFmrl: true,
      fmrlAccount: 'DINILMUSICK',
      sourceAccount: 'SUNILGOVINDA',
      runner_os: 'macos-15',
      mode: 'direct',
      command: 'swift --version',
      fmrlAuthorization: createFmrlAuthorization({
        workload: {
          repository: 'dinilsdesktopapps/atax-remote-macos',
          ref: SHA_40,
          runner_os: 'macos-15',
          mode: 'direct',
          command: 'swift --version',
        },
        decision: 'approved',
        selectedHostAccount: 'DINILMUSICK',
        sourceAccountAuthorization: { authorized: true, account: 'SUNILGOVINDA' },
      }),
      db,
      secretWriter: async (_f, repo, token, name, value) => {
        secretsWritten.push({ repo, token, name, value });
      },
    },
    resolveCredential: (_prov, alias) => ({
      provider: 'github',
      alias,
      token: alias === 'DINILMUSICK' ? 'tok-dinil' : 'tok-sunil',
    }),
    allocationState: createCiAllocationState(),
    fetcher,
  });

  assert.equal(res.ok, true);
  assert.equal(res.tier, 'D_FMRL_LAST_RESORT');
  assert.equal(res.account, 'DINILMUSICK');
  assert.equal(res.execution.host_account, 'DINILMUSICK');
  assert.equal(res.execution.source_account, 'SUNILGOVINDA');
  assert.equal(res.execution.runner_os, 'macos-15');
  const cloneSecret = secretsWritten.find((s) => s.name === 'FMRL_PRIVATE_REPO_TOKEN');
  assert.ok(cloneSecret, 'FMRL_PRIVATE_REPO_TOKEN must be written');
  assert.equal(cloneSecret.token, 'tok-dinil', 'Host account token writes the secret to host pool repo');
  assert.equal(cloneSecret.value, 'tok-sunil', 'Source account token is stored for private repo clone');
  const cfgSecret = secretsWritten.find((s) => s.name === 'FMRL_RUN_CONFIG');
  assert.ok(cfgSecret, 'FMRL_RUN_CONFIG must be written');
  const parsedCfg = JSON.parse(cfgSecret.value);
  assert.equal(Buffer.from(parsedCfg.command_b64, 'base64').toString('utf8'), 'swift --version');
  assert.equal(dispatches.length, 1);
  assert.equal(dispatches[0].body.inputs.runner_os, 'macos-15');

  // Also verify unified tool atax_ci_run does NOT reject non-MCP_GITHUB_OWNER repo
  const ciRunTool = findTool(unifiedTools, 'atax_ci_run');
  await assert.doesNotReject(async () => {
    const out = await ciRunTool.invoke(
      {
        repository: 'dinilsdesktopapps/atax-remote-macos',
        ref: SHA_40,
        visibility: 'private',
        source_provider: 'github',
        allow_direct_private_github_actions: false,
        force_fmrl: true,
        fmrl_account: 'DINILMUSICK',
        source_account: 'SUNILGOVINDA',
        runner_os: 'macos-15',
        mode: 'direct',
        fmrl_authorization: createFmrlAuthorization({
          workload: {
            repository: 'dinilsdesktopapps/atax-remote-macos',
            ref: SHA_40,
            runner_os: 'macos-15',
            mode: 'direct',
          },
          decision: 'approved',
          selectedHostAccount: 'DINILMUSICK',
          sourceAccountAuthorization: { authorized: true, account: 'SUNILGOVINDA' },
        }),
      },
      db,
      principal,
      { env: { ...env, __testFmrlSecretWriter: undefined }, fetcher: async (url, init = {}) => {
        if (url.includes('/actions/secrets/public-key')) {
          return Response.json({ key_id: 'k1', key: Buffer.alloc(32, 7).toString('base64') });
        }
        if ((init.method || 'GET') === 'PUT' && url.includes('/actions/secrets/')) {
          return new Response(null, { status: 204 });
        }
        return fetcher(url, init);
      } }
    );
    assert.equal(out.tier, 'D_FMRL_LAST_RESORT');
    assert.equal(out.account, 'DINILMUSICK');
  });
});

test('atax_fmrl_create_run_dispose supports decoupled host_account + source_account + command and get_status auto-resolves account', async () => {
  const secrets = [];
  const dispatchCalls = [];
  let registeredReqId = null;
  const fetcher = async (url, init = {}) => {
    const method = init.method || 'GET';
    if (method === 'POST' && url.includes('/actions/workflows/fmrl-pool.yml/dispatches')) {
      dispatchCalls.push({ auth: init.headers.authorization, body: JSON.parse(init.body) });
      return new Response(null, { status: 204 });
    }
    if (method === 'GET' && url.includes('/actions/workflows/fmrl-pool.yml/runs?')) {
      assert.equal(init.headers.authorization, 'Bearer tok-dinil');
      return Response.json({
        workflow_runs: [
          {
            id: 9001,
            name: `FMRL ${registeredReqId}`,
            status: 'completed',
            conclusion: 'success',
            html_url: 'https://github.com/dinilmusick/FMRL-POOL-DINILMUSICK-1/actions/runs/9001',
          },
        ],
      });
    }
    if (method === 'GET' && url.includes('/actions/runs/9001/jobs')) {
      return Response.json({
        jobs: [{ steps: [{ name: 'Remove private checkout', conclusion: 'success' }] }],
      });
    }
    throw new Error(`Unexpected fetch: ${method} ${url}`);
  };
  const db = {
    rpc: async (name, params) => {
      if (name === 'atax_fmrl_pool_lease_v1') {
        assert.equal(params.account_alias_in, 'DINILMUSICK');
        return {
          status: 'active',
          pool_id: 'pool-dinil-1',
          repository_full_name: 'dinilmusick/FMRL-POOL-DINILMUSICK-1',
          source_repository: 'dinilsdesktopapps/atax-remote-macos',
          expires_at: '2026-12-18T18:00:00Z',
        };
      }
      if (name === 'atax_fmrl_run_register_v1') {
        registeredReqId = params.request_id_in;
        return { status: 'dispatched', request_id: registeredReqId };
      }
      if (name === 'atax_fmrl_run_get_v1') {
        return {
          request_id: params.request_id_in,
          pool_id: 'pool-dinil-1',
          account_alias: 'DINILMUSICK',
          repository_full_name: 'dinilmusick/FMRL-POOL-DINILMUSICK-1',
          pool_expires_at: '2026-12-18T18:00:00Z',
        };
      }
      if (name === 'atax_fmrl_pool_release_v1') return { status: 'idle' };
      if (name === 'atax_fmrl_run_update_v1') return { status: params.status_in };
      throw new Error(`Unexpected RPC: ${name}`);
    },
  };
  const env = {
    MCP_ATAX_OWNER_JWT_SUBJECT: 'owner-1',
    MCP_GITHUB_OWNER: 'dinilmusick',
    GH_KEY_DINILMUSICK: 'tok-dinil',
    GH_KEY_SUNILGOVINDA: 'tok-sunil',
    __testFmrlSecretWriter: async (_f, repo, token, name, value) => {
      secrets.push({ repo, token, name, value });
    },
  };
  const principal = { id: 'owner-1', authMethod: 'jwt', scopes: new Set(['atax:fmrl:execute', 'atax:admin']) };

  const dispatchTool = findTool(githubTools, 'atax_fmrl_create_run_dispose');
  const out = await dispatchTool.invoke(
    {
      repository: 'dinilsdesktopapps/atax-remote-macos',
      ref: SHA_40,
      host_account: 'DINILMUSICK',
      source_account: 'SUNILGOVINDA',
      runner_os: 'macos-15',
      mode: 'direct',
      command: 'echo ok',
      fmrl_authorization: createFmrlAuthorization({
        workload: {
          repository: 'dinilsdesktopapps/atax-remote-macos',
          ref: SHA_40,
          runner_os: 'macos-15',
          mode: 'direct',
          command: 'echo ok',
        },
        decision: 'approved',
        selectedHostAccount: 'DINILMUSICK',
        sourceAccountAuthorization: { authorized: true, account: 'SUNILGOVINDA' },
      }),
    },
    db,
    principal,
    { env, fetcher }
  );

  assert.equal(out.account, 'DINILMUSICK');
  assert.equal(out.host_account, 'DINILMUSICK');
  assert.equal(out.source_account, 'SUNILGOVINDA');
  assert.equal(out.runner_os, 'macos-15');
  assert.equal(dispatchCalls[0].auth, 'Bearer tok-dinil');
  const cloneSec = secrets.find((s) => s.name === 'FMRL_PRIVATE_REPO_TOKEN');
  assert.equal(cloneSec?.value, 'tok-sunil');

  // Auto-resolve host account in get_status when account is omitted
  const statusTool = findTool(githubTools, 'atax_fmrl_get_status');
  const status = await statusTool.invoke({ request_id: out.request_id }, db, principal, { env, fetcher });
  assert.equal(status.account, 'DINILMUSICK');
  assert.equal(status.conclusion, 'success');
  assert.equal(status.cleanup_verified, true);
});

test('ensureGithubFmrlPool upgrades stale POOL_WORKFLOW on active pool when security_config_hash differs', async () => {
  const putUrls = [];
  const fetcher = async (url, init = {}) => {
    const method = init.method || 'GET';
    if (method === 'GET' && url.includes('/contents/.github/workflows/fmrl-pool.yml')) {
      return Response.json({ sha: 'old-workflow-sha-123' });
    }
    if (method === 'PUT' && url.includes('/contents/.github/workflows/fmrl-pool.yml')) {
      putUrls.push({ url, body: JSON.parse(init.body) });
      return Response.json({ content: { sha: 'new-workflow-sha-456' } });
    }
    throw new Error(`Unexpected fetch: ${method} ${url}`);
  };
  const db = {
    rpc: async (name) => {
      if (name === 'atax_fmrl_pool_lease_v1') {
        return {
          status: 'active',
          pool_id: 'pool-upgrade-1',
          repository_full_name: 'dinilmusick/FMRL-POOL-DINILMUSICK-UPG',
          source_repository: 'dinilsdesktopapps/atax-remote-macos',
          security_config_hash: 'outdated-hash-value',
        };
      }
      throw new Error(`Unexpected RPC: ${name}`);
    },
  };
  await ensureGithubFmrlPool({
    db,
    fetcher,
    selected: { alias: 'DINILMUSICK', token: 'tok-dinil' },
    sourceRepository: 'dinilsdesktopapps/atax-remote-macos',
    cloneToken: 'tok-sunil',
    secretWriter: async () => {},
  });
  assert.equal(putUrls.length, 1);
  assert.equal(putUrls[0].body.sha, 'old-workflow-sha-123');
});

test('POOL_WORKFLOW supports macOS native Darwin execution, custom command, and Swift/macOS auto-detection while preserving log suppression', () => {
  const wf = fmrlPoolConstants.POOL_WORKFLOW;
  assert.ok(wf.includes('FMRL_DIRECT_COMMAND_B64'));
  assert.ok(wf.includes('uname -s'));
  assert.ok(wf.includes('Darwin'));
  assert.ok(wf.includes('Package.swift'));
  assert.ok(wf.includes('macos/tests/WorkspaceTests.swift'));
  assert.ok(wf.includes('macos/install-macos-menubar.sh'));
  assert.ok(wf.includes('/tmp/fmrl-direct-raw.log'));
  assert.ok(wf.includes('/tmp/fmrl-nested-raw.log'));
  assert.ok(wf.includes('sudo rm -rf -- target'));
  assert.ok(!wf.includes('actions/checkout'));
});
