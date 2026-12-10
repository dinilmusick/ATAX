import test from 'node:test';
import assert from 'node:assert/strict';
import {vercelTools} from './vercel-tools.mjs';

const owner = {id: 'oauth-owner', authMethod: 'jwt'};
const env = {
  MCP_ATAX_OWNER_JWT_SUBJECT: 'oauth-owner',
  VERCEL_KEY_TODADJP: 'vercel-secret-token-123',
  VERCEL_TEAM_ID_TODADJP: 'team_todadjp_1',
  GH_KEY_DEXTRO1N1LAEVO: 'gh-secret-token-456',
};

const find = (name) => vercelTools.find((t) => t.name === name);
const invoke = (name, args, fetcher, config = env) =>
  find(name).invoke(args, null, owner, {env: config, fetcher});

test('atax_vercel_project_delete deletes project and verifies HTTP 404 removal', async () => {
  let deleted = false;
  const calls = [];
  const fetcher = async (url, opts = {}) => {
    calls.push({url, method: opts.method || 'GET', auth: opts.headers?.authorization});
    if (url.includes('/v9/projects/old-app') && opts.method === 'DELETE') {
      deleted = true;
      return new Response(null, {status: 204});
    }
    if (url.includes('/v9/projects/old-app') && (!opts.method || opts.method === 'GET')) {
      return deleted
        ? Response.json({error: {message: 'Project not found'}}, {status: 404})
        : Response.json({id: 'prj_1', name: 'old-app'});
    }
    return Response.json({}, {status: 404});
  };
  const res = await invoke('atax_vercel_project_delete', {account: 'TODADJP', project_id_or_name: 'old-app'}, fetcher);
  assert.equal(res.operation, 'vercel_project_delete');
  assert.equal(res.deleted, true);
  assert.equal(res.verified_deleted, true);
  assert.equal(res.team_id, 'team_todadjp_1');
  assert.ok(calls.some((c) => c.method === 'DELETE' && c.url.includes('teamId=team_todadjp_1')));
  assert.ok(calls.every((c) => c.auth === 'Bearer vercel-secret-token-123'));
});

test('atax_vercel_project_git_deploy creates GitHub-linked project and triggers initial Git-backed deployment', async () => {
  const calls = [];
  const fetcher = async (url, opts = {}) => {
    const body = opts.body ? JSON.parse(opts.body) : null;
    calls.push({url, method: opts.method || 'GET', auth: opts.headers?.authorization, body});
    if (url.includes('/v9/projects/srkl-engine') && (!opts.method || opts.method === 'GET')) {
      return Response.json({error: {message: 'Not found'}}, {status: 404});
    }
    if (url.includes('/v11/projects') && opts.method === 'POST') {
      return Response.json({
        id: 'prj_srkl_1',
        name: 'srkl-engine',
        framework: 'vite',
        link: {
          type: 'github',
          org: 'dextro1n1laevo',
          repo: 'Srkl-Engine',
          repoId: 998877,
          productionBranch: 'main',
        },
      });
    }
    if (url.includes('/v13/deployments') && opts.method === 'POST') {
      return Response.json({
        id: 'dpl_123',
        name: 'srkl-engine',
        url: 'srkl-engine-abc.vercel.app',
        readyState: 'QUEUED',
        target: 'production',
        inspectorUrl: 'https://vercel.com/team/srkl-engine/dpl_123',
      });
    }
    return Response.json({}, {status: 404});
  };

  const res = await invoke('atax_vercel_project_git_deploy', {
    account: 'TODADJP',
    repository: 'dextro1n1laevo/Srkl-Engine',
    framework: 'vite',
    build_command: 'bun run build',
  }, fetcher);

  assert.equal(res.operation, 'vercel_project_git_deploy');
  assert.equal(res.created, true);
  assert.equal(res.project_id, 'prj_srkl_1');
  assert.equal(res.project_name, 'srkl-engine');
  assert.equal(res.repository, 'dextro1n1laevo/Srkl-Engine');
  assert.equal(res.branch, 'main');
  assert.equal(res.deployment.id, 'dpl_123');
  assert.equal(res.deployment.url, 'https://srkl-engine-abc.vercel.app');
  const createCall = calls.find((c) => c.url.includes('/v11/projects'));
  assert.deepEqual(createCall.body.gitRepository, {type: 'github', repo: 'dextro1n1laevo/Srkl-Engine'});
  const deployCall = calls.find((c) => c.url.includes('/v13/deployments'));
  assert.deepEqual(deployCall.body.gitSource, {type: 'github', ref: 'main', repoId: 998877});
  assert.ok(!JSON.stringify(res).includes('vercel-secret-token-123'));
});

test('atax_vercel_project_git_deploy rejects deploying over a project linked to a different repository', async () => {
  const fetcher = async (url) => {
    if (url.includes('/v9/projects/srkl-engine')) {
      return Response.json({
        id: 'prj_existing',
        name: 'srkl-engine',
        link: {type: 'github', org: 'dinilmusick', repo: 'Srkl-Engine', repoId: 111},
      });
    }
    return Response.json({}, {status: 404});
  };
  await assert.rejects(
    invoke('atax_vercel_project_git_deploy', {
      account: 'TODADJP',
      repository: 'dextro1n1laevo/Srkl-Engine',
    }, fetcher),
    /already linked to "dinilmusick\/Srkl-Engine"/
  );
});
