import test from 'node:test';
import assert from 'node:assert/strict';
import {browserTools} from './browser-tools.mjs';

function findTool(name) {
  const found = browserTools.find((t) => t.name === name);
  assert.ok(found, `Expected browser tool ${name} to be registered`);
  return found;
}

test('MCP Hybrid Browser Workspace session tools drive create, command, handoff, resume, list, get, and close', async () => {
  const sessions = new Map();
  const interventions = new Map();
  const commands = [];

  const fakeCoordinator = {
    hasCloudflareAdapter: () => true,
    listWorkers: () => [{workerId: 'mac-mini-1', online: true, healthy: true, activeSessions: 0}],
    listSessions: (owner) => Array.from(sessions.values()).filter((s) => s.ownerSubject === owner),
    getSession: (id, owner) => {
      const s = sessions.get(id);
      if (!s || s.ownerSubject !== owner) throw new Error('Not found');
      return {session: s, interventions: interventions.get(id) || [], events: []};
    },
    createSession: async (input) => {
      const s = {
        sessionId: 'bsess_mcp_test_1',
        ownerSubject: input.ownerSubject,
        provider: 'cloudflare_browser_run',
        providerSessionId: 'cf_sess_mcp_1',
        workerId: null,
        status: 'active',
        lease: {workerId: 'cloudflare-browser-run', epoch: 1},
        checkpoint: input.startUrl ? {url: input.startUrl, capturedAt: new Date().toISOString()} : null,
        tabs: [{targetId: 't1', url: 'about:blank', active: true}],
      };
      sessions.set(s.sessionId, s);
      interventions.set(s.sessionId, []);
      return s;
    },
    executeCommand: async (_owner, cmd) => {
      commands.push(cmd);
      return {
        commandId: cmd.commandId,
        sessionId: cmd.sessionId,
        leaseEpoch: cmd.leaseEpoch,
        ok: true,
        tab: cmd.type === 'new_tab' ? {targetId: 't2', url: cmd.payload.url, active: true} : undefined,
        url: cmd.payload?.url,
        executedAt: new Date().toISOString(),
      };
    },
    requestIntervention: async (input) => {
      const s = sessions.get(input.sessionId);
      s.status = 'paused_for_user';
      const item = {
        interventionId: 'int_mcp_1',
        sessionId: input.sessionId,
        reason: input.reason,
        instructions: input.instructions,
        status: 'pending',
        expiresAt: new Date(Date.now() + 600_000).toISOString(),
      };
      interventions.get(input.sessionId).push(item);
      return item;
    },
    mintLiveViewGrant: async (input) => ({
      capabilityToken: 'vcap.test.sig',
      sessionId: input.sessionId,
      scope: input.scope,
      expiresAt: new Date(Date.now() + 600_000).toISOString(),
      provider: 'cloudflare_browser_run',
      viewerEndpoint: `/api/browser/sessions/${input.sessionId}/live-view/stream`,
      readonly: input.scope === 'view',
    }),
    resolveIntervention: async (input) => {
      const s = sessions.get(input.sessionId);
      const item = interventions.get(input.sessionId).find((i) => i.interventionId === input.interventionId);
      item.status = input.action === 'done' ? 'completed' : 'failed';
      s.status = input.action === 'done' ? 'active' : 'failed';
      return {session: s, intervention: item};
    },
    closeSession: async (id) => {
      const s = sessions.get(id);
      s.status = 'closed';
      return s;
    },
  };

  const ctx = {
    env: {
      __appOrigin: 'https://atax.todadjp.workers.dev',
      __getBrowserControlPlane: async () => ({
        coordinator: fakeCoordinator,
        cloudflareAccountAlias: 'TODADJP',
      }),
    },
    fetcher: globalThis.fetch,
  };

  const createTool = findTool('atax_browser_session_create');
  const created = await createTool.invoke(
    {
      start_url: 'https://github.com/dinilsmobileapps/atax-remote-android/settings/secrets/actions',
      intent: 'Add PUBLIC_RELEASES_TOKEN secret',
      pause_for_user: true,
      intervention_reason: 'authentication',
      intervention_instructions: 'Sign in to GitHub and save PUBLIC_RELEASES_TOKEN.',
    },
    null,
    {id: 'owner'},
    ctx
  );

  assert.equal(created.operation, 'browser_session_create');
  assert.equal(created.cloudflare_account, 'TODADJP');
  assert.equal(created.session.sessionId, 'bsess_mcp_test_1');
  assert.equal(commands.length, 1);
  assert.equal(commands[0].type, 'new_tab');
  assert.equal(created.intervention.interventionId, 'int_mcp_1');
  assert.equal(created.live_view.scope, 'interact');
  assert.ok(created.handoff_url.startsWith('https://atax.todadjp.workers.dev/?tab=browser&session=bsess_mcp_test_1'));
  assert.ok(created.handoff_url.includes('providerSessionId=cf_sess_mcp_1'));

  const listRes = await findTool('atax_browser_sessions_list').invoke({}, null, {id: 'owner'}, ctx);
  assert.equal(listRes.sessions.length, 1);
  assert.equal(listRes.cloudflare_available, true);

  const resumeRes = await findTool('atax_browser_session_resume').invoke(
    {
      session_id: 'bsess_mcp_test_1',
      action: 'done',
      verified_url: 'https://github.com/dinilsmobileapps/atax-remote-android/settings/secrets/actions',
      note: 'Secret saved',
    },
    null,
    {id: 'owner'},
    ctx
  );
  assert.equal(resumeRes.session.status, 'active');

  const cmdRes = await findTool('atax_browser_session_command').invoke(
    {
      session_id: 'bsess_mcp_test_1',
      type: 'navigate',
      payload: {url: 'https://github.com/dinilsmobileapps/atax-remote-ios/settings/secrets/actions'},
    },
    null,
    {id: 'owner'},
    ctx
  );
  assert.equal(cmdRes.result.ok, true);

  const closeRes = await findTool('atax_browser_session_close').invoke(
    {session_id: 'bsess_mcp_test_1', reason: 'done'},
    null,
    {id: 'owner'},
    ctx
  );
  assert.equal(closeRes.session.status, 'closed');
});

test('atax_browser_render auto-selects primary configured Cloudflare account when account is omitted', async () => {
  const seenUrls = [];
  const ctx = {
    env: {
      MCP_SHARED_TOKEN_SHA256: 'hash',
      MCP_SHARED_SUBJECT: 'owner',
      CF_KEY_ALPHA: 'cf_tok_alpha',
      CF_KEY_TODADJP: 'cf_tok_todadjp',
      CLOUDFLARE_ACCOUNT_ID_TODADJP: 'acc_todadjp_123',
    },
    fetcher: async (url) => {
      seenUrls.push(String(url));
      return new Response(JSON.stringify({success: true, result: '# Rendered OK'}), {
        status: 200,
        headers: {'content-type': 'application/json'},
      });
    },
  };
  const res = await findTool('atax_browser_render').invoke(
    {url: 'https://atax.dextro1n1laevo.workers.dev/', mode: 'markdown'},
    null,
    {id: 'owner', authMethod: 'shared'},
    ctx
  );
  assert.equal(res.account, 'TODADJP');
  assert.equal(res.cloudflare_account_id, 'acc_todadjp_123');
  assert.equal(res.result, '# Rendered OK');
  assert.ok(seenUrls.some((u) => u.includes('/accounts/acc_todadjp_123/browser-rendering/markdown')));
});
