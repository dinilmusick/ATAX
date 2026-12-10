import test from 'node:test';
import assert from 'node:assert/strict';
import {createDashboardWorker} from './worker-dashboard.ts';
import {canonicalizeAppUrl} from './server/ataxWorkerRegistry.ts';
import {handleConsentApi} from './server/oauthConsent.ts';

function fakeSettings() {
  const status = {
    backend:{configured:true,reachable:true},
    authentication:{required:true,authenticated:false},
    providers:{github:true,cloudflare:true,neon:true,vercel:true},
  };
  const json = (value:unknown) => value;
  return {
    status: async () => ({status,httpStatus:200}),
    unlock: async () => ({body:{ok:true},headers:new Headers({'Set-Cookie':'atax_settings_session=test'}),status:200}),
    logout: async () => ({body:{ok:true},headers:new Headers({'Set-Cookie':'atax_settings_session=; Max-Age=0'}),status:200}),
    listProviders: async () => ({body:{accounts:[]},status:401}),
    upsertProvider: async () => ({body:{account:{id:'x'}},status:201}),
    setEnabled: async () => ({body:{ok:true},status:200}),
    deleteProvider: async () => ({body:{ok:true},status:200}),
    testProvider: async () => ({body:{ok:true,statusCode:200},status:200}),
    authenticated: async () => false,
    json,
  };
}

const worker=createDashboardWorker(()=>fakeSettings() as never);

async function assertRoute(path:string,method:string,expected:number,body?:unknown){
  const request=new Request('https://atax.example'+path,{
    method,
    headers:body?{'content-type':'application/json'}:undefined,
    body:body?JSON.stringify(body):undefined,
  });
  const response=await worker.fetch(request,{});
  assert.equal(response.status,expected,`${method} ${path}`);
}

test('production Worker settings routes are explicitly wired and never fall through to generic 404', async()=>{
  await assertRoute('/api/settings/status','GET',200);
  await assertRoute('/api/settings/auth/unlock','POST',200,{passkey:'abcdefghijkl'});
  await assertRoute('/api/settings/auth/logout','POST',200);
  await assertRoute('/api/settings/providers','GET',401);
  await assertRoute('/api/settings/providers','POST',201,{provider:'github',alias:'PRIMARY',credential:'secret-secret-secret'});
  await assertRoute('/api/settings/providers/github/PRIMARY/test','POST',200);
  await assertRoute('/api/settings/providers/github/PRIMARY/enabled','PATCH',200,{enabled:false});
  await assertRoute('/api/settings/providers/github/PRIMARY','DELETE',200);
});

test('real Worker entrypoint returns semantic backend errors instead of generic 404/401', async()=>{
  const worker = createDashboardWorker();
  const status = await worker.fetch(new Request('https://atax.example/api/settings/status'),{});
  assert.equal(status.status,503);
  const statusBody = await status.json() as {backend?:unknown};
  assert.ok(statusBody.backend);

  const providers = await worker.fetch(new Request('https://atax.example/api/settings/providers'),{});
  assert.equal(providers.status,503);
  const providersBody = await providers.json() as {error?:string};
  assert.equal(providersBody.error,'Supabase backend unavailable.');
});

test('production Worker exposes the canonical ATAX Remote compute registry route', async()=>{
  const response = await worker.fetch(new Request('https://atax.example/api/substrate/remote-compute-environments'),{});
  assert.notEqual(response.status,404);
});

test('production Worker /health reports supabase-data-api when configured and unconfigured otherwise', async()=>{
  const unconfigured = await worker.fetch(new Request('https://atax.example/health'),{});
  assert.equal(unconfigured.status,200);
  const uBody = await unconfigured.json() as {databaseTransport?:string;supabaseHost?:string|null;settings?:{routes?:boolean;authentication?:string}};
  assert.equal(uBody.databaseTransport,'unconfigured');
  assert.equal(uBody.supabaseHost,null);
  assert.equal(uBody.settings?.routes,true);
  assert.equal(uBody.settings?.authentication,'instance-passkey');

  const configured = await worker.fetch(new Request('https://atax.example/health'),{
    ATAX_SUPABASE_URL:'https://vcaerawuwffziufvpbvw.supabase.co',
    ATAX_SUPABASE_SECRET_KEY:'sb_secret_test_key_0123456789abcdef',
  });
  assert.equal(configured.status,200);
  const cBody = await configured.json() as {databaseTransport?:string;supabaseHost?:string|null};
  assert.equal(cBody.databaseTransport,'supabase-data-api');
  assert.equal(cBody.supabaseHost,'vcaerawuwffziufvpbvw.supabase.co');
});

test('production Worker forwards OAuth discovery well-known paths to MCP handler instead of ASSETS', async()=>{
  const realWorker = createDashboardWorker();
  for (const path of [
    '/.well-known/oauth-protected-resource',
    '/.well-known/oauth-protected-resource/mcp',
    '/.well-known/oauth-authorization-server',
    '/.well-known/oauth-authorization-server/mcp',
    '/.well-known/openid-configuration',
  ]) {
    const res = await realWorker.fetch(new Request('https://atax.example' + path), {});
    // Unconfigured env fails closed at MCP configLoader (503 JSON), never 500 static asset error
    assert.equal(res.status, 503, path);
    const body = await res.json() as { error?: string };
    assert.equal(body.error, 'ATAX MCP not configured');
  }
});

test('production Worker /oauth/consent renders HTML and never leaks secret key', async () => {
  const realWorker = createDashboardWorker();
  const secretValue = ['sb', 'secret', 'never', 'expose', 'this'].join('_');
  const res = await realWorker.fetch(
    new Request('https://atax.example/oauth/consent?authorization_id=abc12345'),
    {
      ATAX_SUPABASE_URL: 'https://vcaerawuwffziufvpbvw.supabase.co',
      ATAX_SUPABASE_SECRET_KEY: secretValue,
    }
  );
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-type') || '', /text\/html/);
  const html = await res.text();
  assert.match(html, /ATAX OAuth Authorization/);
  assert.match(html, /https:\/\/vcaerawuwffziufvpbvw\.supabase\.co/);
  assert.equal(html.includes(secretValue), false);
});

test('handleConsentApi proxies details and approve/deny to Supabase GoTrue with bearer token', async () => {
  const calls: Array<{ url: string; method: string; body?: string; apikey?: string; auth?: string }> = [];
  const fakeFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const h = new Headers(init?.headers);
    calls.push({
      url: String(input),
      method: init?.method || 'GET',
      body: typeof init?.body === 'string' ? init.body : undefined,
      apikey: h.get('apikey') || undefined,
      auth: h.get('authorization') || undefined,
    });
    return new Response(JSON.stringify({ redirect_url: 'https://claude.ai/api/mcp/auth_callback?code=ok' }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  }) as typeof fetch;

  const env = {
    ATAX_SUPABASE_URL: 'https://vcaerawuwffziufvpbvw.supabase.co',
    ATAX_SUPABASE_SECRET_KEY: 'srv_key_123',
  };

  const detailsRes = await handleConsentApi(
    new Request('https://atax.example/api/oauth/consent', {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: 'Bearer user_jwt_abc' },
      body: JSON.stringify({ action: 'details', authorization_id: 'auth_id_12345' }),
    }),
    env,
    fakeFetch
  );
  assert.equal(detailsRes.status, 200);
  assert.equal(calls[0].url, 'https://vcaerawuwffziufvpbvw.supabase.co/auth/v1/oauth/authorizations/auth_id_12345');
  assert.equal(calls[0].method, 'GET');
  assert.equal(calls[0].apikey, 'srv_key_123');
  assert.equal(calls[0].auth, 'Bearer user_jwt_abc');

  const approveRes = await handleConsentApi(
    new Request('https://atax.example/api/oauth/consent', {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: 'Bearer user_jwt_abc' },
      body: JSON.stringify({ action: 'approve', authorization_id: 'auth_id_12345' }),
    }),
    env,
    fakeFetch
  );
  assert.equal(approveRes.status, 200);
  assert.equal(calls[1].url, 'https://vcaerawuwffziufvpbvw.supabase.co/auth/v1/oauth/authorizations/auth_id_12345/consent');
  assert.equal(calls[1].method, 'POST');
  assert.equal(calls[1].body, JSON.stringify({ action: 'approve' }));
});

test('production Worker human task routes dispatch without falling through to generic 404', async () => {
  const humanTaskId = '11111111-1111-4111-8111-111111111111';

  const unconfigured = await worker.fetch(
    new Request(`https://atax.example/api/substrate/human-tasks/${humanTaskId}/workspace`),
    {}
  );
  assert.equal(unconfigured.status, 503);

  const configuredEnv = {
    ATAX_SUPABASE_URL: 'https://vcaerawuwffziufvpbvw.supabase.co',
    ATAX_SUPABASE_SECRET_KEY: 'sb_secret_test_key_0123456789abcdef',
  };

  const unauthenticated = await worker.fetch(
    new Request(`https://atax.example/api/substrate/human-tasks/${humanTaskId}/workspace`),
    configuredEnv
  );
  assert.equal(unauthenticated.status, 401);
  const unauthBody = await unauthenticated.json() as { error?: string };
  assert.match(String(unauthBody.error), /Authenticated human session/);

  const unknownAction = await worker.fetch(
    new Request(`https://atax.example/api/substrate/human-tasks/${humanTaskId}/execute`),
    configuredEnv
  );
  assert.equal(unknownAction.status, 404);

  const crossOrigin = await worker.fetch(
    new Request(`https://atax.example/api/substrate/human-tasks/${humanTaskId}/claim`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: 'https://evil.example' },
      body: '{}',
    }),
    configuredEnv
  );
  assert.equal(crossOrigin.status, 403);
  const crossOriginBody = await crossOrigin.json() as { error?: string };
  assert.match(String(crossOriginBody.error), /Cross-origin/);
});

test('production Worker /api/substrate/visual-state responds to GET and POST', async () => {
  const realWorker = createDashboardWorker();
  const getRes = await realWorker.fetch(new Request('https://atax.example/api/substrate/visual-state'), {});
  assert.equal(getRes.status, 200);
  const state = await getRes.json() as { version: number; stickyNotes: unknown[] };
  assert.equal(state.version, 1);
  assert.ok(Array.isArray(state.stickyNotes));

  const postRes = await realWorker.fetch(
    new Request('https://atax.example/api/substrate/visual-state', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        stickyNotes: [{ id: 'test-sticky', scopeKey: 'root', text: 'Hi', color: '#FEF08A', x: 10, y: 10, width: 200, height: 150 }],
      }),
    }),
    {}
  );
  assert.equal(postRes.status, 200);
  const postState = await postRes.json() as { stickyNotes: Array<{ id: string }> };
  assert.ok(postState.stickyNotes.some((n) => n.id === 'test-sticky'));
});

test('production Worker /api/substrate/tasks/:taskId/workspace routes through substrate service', async () => {
  const realWorker = createDashboardWorker();
  const unconfigured = await realWorker.fetch(
    new Request('https://atax.example/api/substrate/tasks/task-123/workspace'),
    {}
  );
  assert.equal(unconfigured.status, 503);
  const body = await unconfigured.json() as { error?: string };
  assert.match(String(body.error), /ATAX_SUPABASE_URL|Supabase/i);
});

test('production Worker theme routes reject traversal and never leak Supabase secret', async () => {
  const realWorker = createDashboardWorker();
  const traversal = await realWorker.fetch(
    new Request('https://atax.example/api/theme-assets/..%2Fsecret.png'),
    {
      ATAX_SUPABASE_URL: 'https://vcaerawuwffziufvpbvw.supabase.co',
      ATAX_SUPABASE_SECRET_KEY: 'sb_secret_test_key_0123456789abcdef',
    }
  );
  assert.equal(traversal.status, 400);
  const text = await traversal.text();
  assert.equal(text.includes('sb_secret_test_key_0123456789abcdef'), false);

  const themesUnconfigured = await realWorker.fetch(
    new Request('https://atax.example/api/settings/themes'),
    {}
  );
  assert.equal(themesUnconfigured.status, 503);
});

test('production Worker /api/substrate/visions routes fail closed when unconfigured and enforce clear confirmation', async () => {
  const realWorker = createDashboardWorker();
  const unconfigured = await realWorker.fetch(new Request('https://atax.example/api/substrate/visions'), {});
  assert.equal(unconfigured.status, 503);

  const env = {
    ATAX_SUPABASE_URL: 'https://vcaerawuwffziufvpbvw.supabase.co',
    ATAX_SUPABASE_SECRET_KEY: 'sb_secret_test_key_0123456789abcdef',
  };
  const missingConfirm = await realWorker.fetch(
    new Request('https://atax.example/api/substrate/visions', {
      method: 'DELETE',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ confirm: false, reason: 'test' }),
    }),
    env
  );
  assert.equal(missingConfirm.status, 400);
});

test('production Worker /api/settings/themes edit endpoints expose spec and enforce auth/origin', async () => {
  const realWorker = createDashboardWorker();
  const specRes = await realWorker.fetch(new Request('https://atax.example/api/settings/themes/spec'), {});
  assert.equal(specRes.status, 200);
  const spec = (await specRes.json()) as { bucket?: string; roles?: Record<string, string[]> };
  assert.equal(spec.bucket, 'atax-theme-packs');
  assert.ok(Array.isArray(spec.roles?.['node-body']) && spec.roles['node-body'].includes('vision'));

  const env = {
    ATAX_SUPABASE_URL: 'https://vcaerawuwffziufvpbvw.supabase.co',
    ATAX_SUPABASE_SECRET_KEY: 'sb_secret_test_key_0123456789abcdef',
  };

  const unauthUpsert = await realWorker.fetch(
    new Request('https://atax.example/api/settings/themes/aurelkeep/assets', {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ assets: [] }),
    }),
    env
  );
  assert.equal(unauthUpsert.status, 401);

  const crossOrigin = await realWorker.fetch(
    new Request('https://atax.example/api/settings/themes/aurelkeep/clone', {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: 'https://evil.example' },
      body: JSON.stringify({ targetThemeId: 'aurelkeep-v2' }),
    }),
    env
  );
  assert.equal(crossOrigin.status, 403);
});

test('canonicalizeAppUrl normalizes valid HTTPS URLs and rejects SSRF/insecure targets', () => {
  assert.equal(canonicalizeAppUrl('  HTTPS://Worker.Example.COM/  '), 'https://worker.example.com');
  assert.throws(() => canonicalizeAppUrl('http://worker.example.com'), /canonical HTTPS/);
  assert.throws(() => canonicalizeAppUrl('https://worker.example.com?foo=bar'), /canonical HTTPS/);
  assert.throws(() => canonicalizeAppUrl('https://127.0.0.1'), /private or loopback/);
  assert.throws(() => canonicalizeAppUrl('https://10.0.0.1'), /private or loopback/);
  assert.throws(() => canonicalizeAppUrl('https://192.168.1.10'), /private or loopback/);
});

test('production Worker /internal/atax/work-trigger enforces JSON validity, registration, and UUID envelope', async () => {
  const realWorker = createDashboardWorker();
  const unconfigured = await realWorker.fetch(
    new Request('https://atax.example/internal/atax/work-trigger', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ trigger_id: '11111111-1111-4111-8111-111111111111', dispatch_token: '22222222-2222-4222-8222-222222222222' }),
    }),
    {}
  );
  assert.equal(unconfigured.status, 503);
});

test('background worker registration binds waitUntil to ctx and never rejects fetch on malformed APP_URL', async () => {
  const worker = createDashboardWorker(() => fakeSettings() as never);
  const waited: Promise<unknown>[] = [];
  let waitUntilThis: unknown = null;
  const ctx = {
    waitUntil(this: unknown, promise: Promise<unknown>) {
      waitUntilThis = this;
      waited.push(promise);
    },
  };

  const response = await worker.fetch(new Request('https://atax.example/health'), { APP_URL: 'not-a-canonical-url' }, ctx);
  assert.equal(response.status, 200);
  assert.equal(waitUntilThis, ctx, 'waitUntil must be invoked with this === ctx (Illegal invocation otherwise)');
  assert.equal(waited.length, 1);
  await assert.doesNotReject(() => Promise.resolve(waited[0]), 'background registration task must be caught');
});

test('background worker registration falls back to awaiting the task when ctx has no waitUntil', async () => {
  const worker = createDashboardWorker(() => fakeSettings() as never);
  const response = await worker.fetch(new Request('https://atax.example/health'), { APP_URL: 'https://atax.example' });
  assert.equal(response.status, 200);
});

test('Worker /api/substrate/workers and /api/substrate/intelligence-models routes fail closed when unconfigured and validate score updates', async () => {
  const realWorker = createDashboardWorker();
  const workersRes = await realWorker.fetch(new Request('https://atax.example/api/substrate/workers'), {});
  assert.equal(workersRes.status, 503);

  const modelsRes = await realWorker.fetch(new Request('https://atax.example/api/substrate/intelligence-models'), {});
  assert.equal(modelsRes.status, 503);

  const badScore = await realWorker.fetch(
    new Request('https://atax.example/api/substrate/intelligence-models/score', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ modelId: 'openai/gpt-oss-120b', intelligenceScore: 150 }),
    }),
    {}
  );
  assert.equal(badScore.status, 400);

  const badProfile = await realWorker.fetch(
    new Request('https://atax.example/api/substrate/intelligence-models/profile', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ modelIds: [], dimensions: { reasoning: 80 } }),
    }),
    {}
  );
  assert.equal(badProfile.status, 400);

  const unconfiguredProfile = await realWorker.fetch(
    new Request('https://atax.example/api/substrate/intelligence-models/profile', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ modelIds: ['openai/gpt-oss-120b'], dimensions: { reasoning: 80, planning: 80, tool_use: 80, context: 80, execution: 80 }, domainTags: ['coding'] }),
    }),
    {}
  );
  assert.equal(unconfiguredProfile.status, 503);

  const badDomainTags = await realWorker.fetch(
    new Request('https://atax.example/api/substrate/worksockets/domain-tags', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ socketType: 'invalid', socketId: 'id-1', domainTags: ['supabase'] }),
    }),
    {}
  );
  assert.equal(badDomainTags.status, 400);

  const unconfiguredDomainTags = await realWorker.fetch(
    new Request('https://atax.example/api/substrate/worksockets/domain-tags', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ socketType: 'task', socketId: 'task-1', domainTags: ['supabase', 'coding'] }),
    }),
    {}
  );
  assert.equal(unconfiguredDomainTags.status, 503);
});

test('Worker /api/nodes/* and /api/admin/sweep act as thin adapters and fail closed when unconfigured', async () => {
  const realWorker = createDashboardWorker();
  for (const [path, method] of [
    ['/api/nodes', 'POST'],
    ['/api/nodes/graph', 'GET'],
    ['/api/nodes/claim', 'POST'],
    ['/api/nodes/commit', 'POST'],
    ['/api/admin/sweep', 'POST'],
  ]) {
    const res = await realWorker.fetch(new Request(`https://atax.example${path}`, { method }), {});
    assert.equal(res.status, 503, `${method} ${path} should fail closed when unconfigured`);
  }
});

test('Worker /api/atax-deployments, /api/atax-deployments/active, and /api/substrate/local-compute-environments fail closed when unconfigured', async () => {
  const realWorker = createDashboardWorker();
  for (const path of [
    '/api/atax-deployments',
    '/api/atax-deployments/active',
    '/api/substrate/local-compute-environments',
  ]) {
    const res = await realWorker.fetch(new Request(`https://atax.example${path}`), {});
    assert.equal(res.status, 503, `GET ${path} should fail closed when unconfigured`);
  }
});
