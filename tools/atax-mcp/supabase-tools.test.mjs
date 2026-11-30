import test from 'node:test';
import assert from 'node:assert/strict';
import {supabaseTools} from './supabase-tools.mjs';
import {fetchProviderUsageSnapshot} from './provider-adapters.mjs';

const owner = {id: 'owner', authMethod: 'shared'};
const outsider = {id: 'outsider', authMethod: 'jwt'};
const env = {
  MCP_SHARED_SUBJECT: 'owner',
  MCP_SHARED_TOKEN_SHA256: 'test-digest',
  SUPABASE_KEY_PERSONAL: 'supa-personal-secret',
  SUPABASE_KEY_WORK: 'supa-work-secret',
  SUPABASE_ORG_SLUG_WORK: 'work-org',
};
const REF = 'abcdefghijklmnopqrst';

const find = name => supabaseTools.find(t => t.name === name);
const invoke = (name, args = {}, principal = owner, config = env, fetcher = async () => Response.json([])) =>
  find(name).invoke(args, null, principal, {env: config, fetcher});

test('multi-account Supabase selection uses requested token and rejects missing alias when ambiguous', async () => {
  const seen = [];
  const fetcher = async (url, opts) => {
    seen.push({url, opts});
    if (url.endsWith('/organizations')) {
      return Response.json([{id: 'org-1', slug: 'work-org', name: 'Work Org'}]);
    }
    if (url.endsWith('/projects')) {
      return Response.json([
        {id: REF, name: 'atax-prod', organization_slug: 'work-org', organization_id: 'org-1', region: 'us-east-1', status: 'ACTIVE_HEALTHY'},
        {id: 'zzzzzzzzzzzzzzzzzzzz', name: 'other-proj', organization_slug: 'other-org', organization_id: 'org-2', region: 'eu-west-1', status: 'ACTIVE_HEALTHY'},
      ]);
    }
    throw new Error('Unexpected URL ' + url);
  };

  const acct = await invoke('atax_supabase_account_get', {account: 'work'}, owner, env, fetcher);
  assert.equal(acct.account, 'WORK');
  assert.equal(acct.configured_org_slug, 'work-org');
  assert.equal(acct.organizations[0].slug, 'work-org');

  const projs = await invoke('atax_supabase_projects_list', {account: 'WORK'}, owner, env, fetcher);
  assert.equal(projs.account, 'WORK');
  assert.equal(projs.org_slug, 'work-org');
  assert.equal(projs.projects.length, 1);
  assert.equal(projs.projects[0].ref, REF);
  assert.ok(seen.every(x => x.opts.headers.authorization === 'Bearer supa-work-secret'));
  assert.ok(!JSON.stringify({acct, projs}).includes('supa-work-secret'));

  await assert.rejects(invoke('atax_supabase_account_get', {}, owner, env, fetcher), /Specify an account alias/);
  await assert.rejects(invoke('atax_supabase_projects_list', {account: 'WORK', org_slug: 'wrong-org'}, owner, env, fetcher), /differs/);
});

test('single-account Supabase config works without explicit alias and outsiders are rejected', async () => {
  const singleEnv = {...env, SUPABASE_KEY_WORK: undefined, SUPABASE_ORG_SLUG_WORK: undefined};
  const fetcher = async () => Response.json([{id: 'org-p', slug: 'personal-org', name: 'Personal'}]);
  const res = await invoke('atax_supabase_account_get', {}, owner, singleEnv, fetcher);
  assert.equal(res.account, 'PERSONAL');
  assert.equal(res.configured_org_slug, null);

  await assert.rejects(invoke('atax_supabase_account_get', {account: 'WORK'}, outsider, env, fetcher), /not authorized/);
  await assert.rejects(invoke('atax_supabase_projects_list', {account: 'PERSONAL'}, outsider, env, fetcher), /not authorized/);
});

test('Supabase project, API keys, SQL, functions, advisors and HTTP 403/500 error handling', async () => {
  const seen = [];
  const fetcher = async (url, opts) => {
    seen.push({url, opts});
    if (url.endsWith(`/projects/${REF}`)) {
      return Response.json({id: REF, name: 'atax', organization_slug: 'work-org', region: 'us-east-1', status: 'ACTIVE_HEALTHY', database: {host: 'db.example.supabase.co', version: '15'}});
    }
    if (url.endsWith('/projects') && opts.method === 'POST') {
      return Response.json({id: REF, name: 'new-db', organization_slug: 'work-org', region: 'us-east-1', status: 'COMING_UP'});
    }
    if (url.endsWith(`/projects/${REF}/api-keys`)) {
      return Response.json([{id: 'k1', name: 'anon', type: 'legacy', prefix: 'eyJ', disabled: false}]);
    }
    if (url.endsWith(`/projects/${REF}/database/query/read-only`)) {
      return Response.json([{ok: 1}]);
    }
    if (url.endsWith(`/projects/${REF}/functions`)) {
      return Response.json([{id: 'fn1', slug: 'hello', name: 'hello', status: 'ACTIVE', version: 2, verify_jwt: true}]);
    }
    if (url.endsWith(`/projects/${REF}/advisors/security`)) {
      return Response.json([{name: 'rls_disabled', level: 'WARN'}]);
    }
    throw new Error('Unexpected URL ' + url);
  };

  const proj = await invoke('atax_supabase_project_get', {account: 'WORK', project_ref: REF}, owner, env, fetcher);
  assert.equal(proj.project.database.version, '15');

  const created = await invoke('atax_supabase_project_create', {account: 'WORK', name: 'new-db', region: 'us-east-1', db_pass: 'super-secret-pass'}, owner, env, fetcher);
  assert.equal(created.project.ref, REF);

  const keys = await invoke('atax_supabase_api_keys_list', {account: 'WORK', project_ref: REF}, owner, env, fetcher);
  assert.equal(keys.keys[0].name, 'anon');

  const sql = await invoke('atax_supabase_sql_query', {account: 'WORK', project_ref: REF, query: 'select 1 as ok', read_only: true}, owner, env, fetcher);
  assert.equal(sql.operation, 'supabase_sql_read_only');
  assert.deepEqual(sql.rows, [{ok: 1}]);

  const fns = await invoke('atax_supabase_functions_list', {account: 'WORK', project_ref: REF}, owner, env, fetcher);
  assert.equal(fns.functions[0].slug, 'hello');

  const adv = await invoke('atax_supabase_advisors_get', {account: 'WORK', project_ref: REF, kind: 'security'}, owner, env, fetcher);
  assert.equal(adv.advisors[0].name, 'rls_disabled');

  await assert.rejects(invoke('atax_supabase_project_get', {account: 'WORK', project_ref: 'bad'}, owner, env, fetcher), /20-character/);
  await assert.rejects(invoke('atax_supabase_account_get', {account: 'WORK'}, owner, env, async () => Response.json({message: 'Forbidden'}, {status: 403})), /HTTP 403/);
  await assert.rejects(invoke('atax_supabase_account_get', {account: 'WORK'}, owner, env, async () => Response.json({error: 'Internal Server Error'}, {status: 500})), /HTTP 500/);
  await assert.rejects(invoke('atax_supabase_account_get', {account: 'WORK'}, owner, env, async () => new Response('not-json', {status: 200})), /invalid JSON/);
});

test('Supabase project update, delete, lifecycle, regions, and usage/quota endpoints', async () => {
  const seen = [];
  const fetcher = async (url, opts) => {
    seen.push({url, opts});
    if (url.endsWith('/organizations')) {
      return Response.json([{id: 'org-1', slug: 'work-org', name: 'Work Org'}]);
    }
    if (url.endsWith('/organizations/work-org')) {
      return Response.json({id: 'org-1', slug: 'work-org', name: 'Work Org', plan: 'free'});
    }
    if (url.endsWith('/organizations/work-org/entitlements')) {
      return Response.json({entitlements: [{feature: {key: 'projects'}, config: {enabled: true}}]});
    }
    if (url.endsWith('/projects') && (!opts.method || opts.method === 'GET')) {
      return Response.json([
        {id: REF, name: 'atax-prod', organization_slug: 'work-org', status: 'ACTIVE_HEALTHY'},
        {id: 'bbbbbbbbbbbbbbbbbbbb', name: 'paused-db', organization_slug: 'work-org', status: 'INACTIVE'},
      ]);
    }
    if (url.includes('/analytics/endpoints/usage.api-counts')) {
      return Response.json({result: [{total_rest_requests: 120, total_auth_requests: 30, total_storage_requests: 5, total_realtime_requests: 2}]});
    }
    if (url.includes('/analytics/endpoints/usage.api-requests-count')) {
      return Response.json({result: [{count: 157}]});
    }
    if (url.endsWith(`/projects/${REF}/config/disk/util`)) {
      return Response.json({metrics: {fs_used_bytes: 104857600, fs_size_bytes: 524288000}});
    }
    if (url.includes('/projects/available-regions')) {
      return Response.json([{code: 'us-east-1', name: 'East US'}]);
    }
    if (url.endsWith(`/projects/${REF}`) && opts.method === 'PATCH') {
      return Response.json({id: REF, name: 'atax-renamed', status: 'ACTIVE_HEALTHY'});
    }
    if (url.endsWith(`/projects/${REF}/pause`) && opts.method === 'POST') {
      return Response.json({status: 'PAUSING'});
    }
    if (url.endsWith(`/projects/${REF}`) && opts.method === 'DELETE') {
      return Response.json({id: 1, ref: REF, name: 'atax-renamed'});
    }
    throw new Error('Unexpected URL ' + url + ' ' + opts.method);
  };

  const usage = await invoke('atax_supabase_usage_get', {account: 'WORK'}, owner, env, fetcher);
  assert.equal(usage.operation, 'supabase_usage_get');
  assert.equal(usage.organization.plan, 'free');
  assert.equal(usage.projects_quota.total_projects, 2);
  assert.equal(usage.projects_quota.active_projects, 1);
  assert.equal(usage.projects_quota.free_active_projects_remaining, 1);
  assert.equal(usage.project_usage.observed_api_requests, 157);
  assert.equal(usage.project_usage.disk_utilization.metrics.fs_used_bytes, 104857600);

  const regions = await invoke('atax_supabase_regions_list', {account: 'WORK'}, owner, env, fetcher);
  assert.equal(regions.regions[0].code, 'us-east-1');

  const updated = await invoke('atax_supabase_project_update', {account: 'WORK', project_ref: REF, name: 'atax-renamed'}, owner, env, fetcher);
  assert.equal(updated.project.name, 'atax-renamed');

  const paused = await invoke('atax_supabase_project_lifecycle', {account: 'WORK', project_ref: REF, action: 'pause'}, owner, env, fetcher);
  assert.equal(paused.operation, 'supabase_project_pause');

  const deleted = await invoke('atax_supabase_project_delete', {account: 'WORK', project_ref: REF}, owner, env, fetcher);
  assert.equal(deleted.deleted, true);

  const snap = await fetchProviderUsageSnapshot({provider: 'supabase', alias: 'WORK', token: 'supa-work-secret', accountId: 'work-org'}, fetcher);
  assert.equal(snap.unit, 'api_requests');
  assert.equal(snap.quota_used, 157);
  assert.equal(snap.quota_total, 50000);
  assert.equal(snap.concurrency_remaining, 1);
  assert.match(snap.note, /Plan: free/);
  assert.match(snap.note, /1 active \/ 2 total/);
});

test('Supabase database migrations, branches, password, config, and secrets management', async () => {
  const fetcher = async (url, opts) => {
    if (url.endsWith(`/projects/${REF}/database/migrations`) && (!opts.method || opts.method === 'GET')) {
      return Response.json([{version: '2026113001', name: 'init'}]);
    }
    if (url.endsWith(`/projects/${REF}/database/migrations`) && opts.method === 'POST') {
      return Response.json({version: '2026113002'});
    }
    if (url.includes(`/projects/${REF}/database/migrations?gte=2026113002`) && opts.method === 'DELETE') {
      return Response.json({rolled_back: ['2026113002']});
    }
    if (url.endsWith(`/projects/${REF}/branches`) && (!opts.method || opts.method === 'GET')) {
      return Response.json([{id: 'br-1', name: 'feat-db', project_ref: 'bbbbbbbbbbbbbbbbbbbb'}]);
    }
    if (url.endsWith(`/projects/${REF}/branches`) && opts.method === 'POST') {
      return Response.json({id: 'br-2', name: 'staging-db', project_ref: 'cccccccccccccccccccc'});
    }
    if (url.endsWith('/branches/br-2') && opts.method === 'PATCH') {
      return Response.json({id: 'br-2', name: 'staging-v2', persistent: true});
    }
    if (url.endsWith('/branches/br-2/merge') && opts.method === 'POST') {
      return Response.json({workflow_run_id: 'run-1'});
    }
    if (url.endsWith('/branches/br-2') && opts.method === 'DELETE') {
      return new Response(null, {status: 204});
    }
    if (url.endsWith(`/projects/${REF}/database/password`) && opts.method === 'PATCH') {
      return Response.json({updated: true});
    }
    if (url.endsWith(`/projects/${REF}/config/database/postgres`) && (!opts.method || opts.method === 'GET')) {
      return Response.json({max_connections: 60});
    }
    if (url.endsWith(`/projects/${REF}/config/database/pooler`) && (!opts.method || opts.method === 'GET')) {
      return Response.json([{pool_mode: 'transaction'}]);
    }
    if (url.endsWith(`/projects/${REF}/database/backups`)) {
      return Response.json({backups: []});
    }
    if (url.endsWith(`/projects/${REF}/config/database/postgres`) && opts.method === 'PUT') {
      return Response.json({max_connections: 100});
    }
    if (url.endsWith(`/projects/${REF}/secrets`) && (!opts.method || opts.method === 'GET')) {
      return Response.json([{name: 'MY_SECRET', value: 'hashed', updated_at: '2026-11-30T00:00:00Z'}]);
    }
    if (url.endsWith(`/projects/${REF}/secrets`) && opts.method === 'POST') {
      return new Response(null, {status: 201});
    }
    if (url.endsWith(`/projects/${REF}/secrets`) && opts.method === 'DELETE') {
      return new Response(null, {status: 204});
    }
    throw new Error('Unexpected URL ' + url + ' ' + opts.method);
  };

  const migs = await invoke('atax_supabase_migrations_list', {account: 'WORK', project_ref: REF}, owner, env, fetcher);
  assert.equal(migs.migrations[0].version, '2026113001');

  const applied = await invoke('atax_supabase_migration_apply', {account: 'WORK', project_ref: REF, name: 'add_items', query: 'create table items(id int primary key);'}, owner, env, fetcher);
  assert.equal(applied.result.version, '2026113002');

  const rolledBack = await invoke('atax_supabase_migration_rollback', {account: 'WORK', project_ref: REF, gte: '2026113002'}, owner, env, fetcher);
  assert.deepEqual(rolledBack.result.rolled_back, ['2026113002']);

  const branches = await invoke('atax_supabase_branches_list', {account: 'WORK', project_ref: REF}, owner, env, fetcher);
  assert.equal(branches.branches[0].name, 'feat-db');

  const brCreated = await invoke('atax_supabase_branch_create', {account: 'WORK', project_ref: REF, branch_name: 'staging-db', persistent: true}, owner, env, fetcher);
  assert.equal(brCreated.branch.id, 'br-2');

  const brUpdated = await invoke('atax_supabase_branch_update', {account: 'WORK', branch_id_or_ref: 'br-2', branch_name: 'staging-v2', persistent: true}, owner, env, fetcher);
  assert.equal(brUpdated.branch.name, 'staging-v2');

  const brMerged = await invoke('atax_supabase_branch_action', {account: 'WORK', branch_id_or_ref: 'br-2', action: 'merge'}, owner, env, fetcher);
  assert.equal(brMerged.result.workflow_run_id, 'run-1');

  const brDeleted = await invoke('atax_supabase_branch_delete', {account: 'WORK', branch_id_or_ref: 'br-2'}, owner, env, fetcher);
  assert.equal(brDeleted.deleted, true);

  const pwUpdated = await invoke('atax_supabase_database_password_update', {account: 'WORK', project_ref: REF, password: 'new-strong-password'}, owner, env, fetcher);
  assert.equal(pwUpdated.updated, true);

  const dbCfg = await invoke('atax_supabase_database_config_get', {account: 'WORK', project_ref: REF}, owner, env, fetcher);
  assert.equal(dbCfg.postgres.max_connections, 60);

  const dbCfgUpd = await invoke('atax_supabase_database_config_update', {account: 'WORK', project_ref: REF, target: 'postgres', config: {max_connections: 100}}, owner, env, fetcher);
  assert.equal(dbCfgUpd.config.max_connections, 100);

  const secList = await invoke('atax_supabase_secrets_list', {account: 'WORK', project_ref: REF}, owner, env, fetcher);
  assert.equal(secList.secrets[0].name, 'MY_SECRET');
  assert.equal(secList.secrets[0].value, undefined);

  const secUpsert = await invoke('atax_supabase_secrets_upsert', {account: 'WORK', project_ref: REF, secrets: [{name: 'MY_SECRET', value: 'secret-val'}]}, owner, env, fetcher);
  assert.equal(secUpsert.count, 1);

  const secDel = await invoke('atax_supabase_secrets_delete', {account: 'WORK', project_ref: REF, names: ['MY_SECRET']}, owner, env, fetcher);
  assert.deepEqual(secDel.deleted, ['MY_SECRET']);
});

test('Supabase Edge Functions CRUD, Storage buckets, Auth/PostgREST config, and TypeScript types', async () => {
  const fetcher = async (url, opts) => {
    if (url.endsWith(`/projects/${REF}/functions/hello`) && (!opts.method || opts.method === 'GET')) {
      return Response.json({id: 'fn-1', slug: 'hello', name: 'hello', status: 'ACTIVE', verify_jwt: true});
    }
    if (url.endsWith(`/projects/${REF}/functions/hello/body`)) {
      return new Response('export default async () => new Response("ok");', {status: 200});
    }
    if (url.endsWith(`/projects/${REF}/functions`) && opts.method === 'POST') {
      return Response.json({id: 'fn-2', slug: 'new-fn', name: 'new-fn', verify_jwt: false});
    }
    if (url.endsWith(`/projects/${REF}/functions/new-fn`) && opts.method === 'PATCH') {
      return Response.json({id: 'fn-2', slug: 'new-fn', verify_jwt: true});
    }
    if (url.endsWith(`/projects/${REF}/functions/new-fn`) && opts.method === 'DELETE') {
      return new Response(null, {status: 204});
    }
    if (url.endsWith(`/projects/${REF}/storage/buckets`) && (!opts.method || opts.method === 'GET')) {
      return Response.json([{id: 'avatars', name: 'avatars', public: true}]);
    }
    if (url.endsWith(`/projects/${REF}/storage/buckets/avatars`) && (!opts.method || opts.method === 'GET')) {
      return Response.json({id: 'avatars', name: 'avatars', public: true});
    }
    if (url.endsWith(`/projects/${REF}/storage/buckets`) && opts.method === 'POST') {
      return Response.json({id: 'uploads', name: 'uploads', public: false});
    }
    if (url.endsWith(`/projects/${REF}/storage/buckets/uploads`) && opts.method === 'PATCH') {
      return Response.json({id: 'uploads', name: 'uploads', public: true});
    }
    if (url.endsWith(`/projects/${REF}/storage/buckets/uploads`) && opts.method === 'DELETE') {
      return new Response(null, {status: 204});
    }
    if (url.endsWith(`/projects/${REF}/config/auth`) && (!opts.method || opts.method === 'GET')) {
      return Response.json({site_url: 'https://atax.example'});
    }
    if (url.endsWith(`/projects/${REF}/config/auth`) && opts.method === 'PATCH') {
      return Response.json({site_url: 'https://atax.dextro1n1laevo.workers.dev'});
    }
    if (url.endsWith(`/projects/${REF}/postgrest`) && (!opts.method || opts.method === 'GET')) {
      return Response.json({db_schema: 'public', max_rows: 1000});
    }
    if (url.endsWith(`/projects/${REF}/postgrest`) && opts.method === 'PATCH') {
      return Response.json({db_schema: 'public,atax_private', max_rows: 2000});
    }
    if (url.includes(`/projects/${REF}/types/typescript`)) {
      return Response.json({types: 'export type Database = { public: {} };'});
    }
    throw new Error('Unexpected URL ' + url + ' ' + opts.method);
  };

  const fnGet = await invoke('atax_supabase_function_get', {account: 'WORK', project_ref: REF, slug: 'hello'}, owner, env, fetcher);
  assert.equal(fnGet.function.slug, 'hello');

  const fnBody = await invoke('atax_supabase_function_body_get', {account: 'WORK', project_ref: REF, slug: 'hello'}, owner, env, fetcher);
  assert.match(fnBody.body, /new Response/);

  const fnCreate = await invoke('atax_supabase_function_create', {account: 'WORK', project_ref: REF, slug: 'new-fn', body: 'export default () => {}', verify_jwt: false}, owner, env, fetcher);
  assert.equal(fnCreate.function.slug, 'new-fn');

  const fnUpdate = await invoke('atax_supabase_function_update', {account: 'WORK', project_ref: REF, slug: 'new-fn', verify_jwt: true}, owner, env, fetcher);
  assert.equal(fnUpdate.function.verify_jwt, true);

  const fnDelete = await invoke('atax_supabase_function_delete', {account: 'WORK', project_ref: REF, slug: 'new-fn'}, owner, env, fetcher);
  assert.equal(fnDelete.deleted, true);

  const buckets = await invoke('atax_supabase_storage_buckets_list', {account: 'WORK', project_ref: REF}, owner, env, fetcher);
  assert.equal(buckets.buckets[0].id, 'avatars');

  const bucketGet = await invoke('atax_supabase_storage_bucket_get', {account: 'WORK', project_ref: REF, bucket_id: 'avatars'}, owner, env, fetcher);
  assert.equal(bucketGet.bucket.public, true);

  const bucketCreate = await invoke('atax_supabase_storage_bucket_create', {account: 'WORK', project_ref: REF, name: 'uploads', public: false}, owner, env, fetcher);
  assert.equal(bucketCreate.bucket.id, 'uploads');

  const bucketUpdate = await invoke('atax_supabase_storage_bucket_update', {account: 'WORK', project_ref: REF, bucket_id: 'uploads', public: true}, owner, env, fetcher);
  assert.equal(bucketUpdate.bucket.public, true);

  const bucketDelete = await invoke('atax_supabase_storage_bucket_delete', {account: 'WORK', project_ref: REF, bucket_id: 'uploads'}, owner, env, fetcher);
  assert.equal(bucketDelete.deleted, true);

  const authGet = await invoke('atax_supabase_auth_config_get', {account: 'WORK', project_ref: REF}, owner, env, fetcher);
  assert.equal(authGet.config.site_url, 'https://atax.example');

  const authUpd = await invoke('atax_supabase_auth_config_update', {account: 'WORK', project_ref: REF, config: {site_url: 'https://atax.dextro1n1laevo.workers.dev'}}, owner, env, fetcher);
  assert.equal(authUpd.config.site_url, 'https://atax.dextro1n1laevo.workers.dev');

  const pgGet = await invoke('atax_supabase_postgrest_config_get', {account: 'WORK', project_ref: REF}, owner, env, fetcher);
  assert.equal(pgGet.config.max_rows, 1000);

  const pgUpd = await invoke('atax_supabase_postgrest_config_update', {account: 'WORK', project_ref: REF, config: {max_rows: 2000}}, owner, env, fetcher);
  assert.equal(pgUpd.config.max_rows, 2000);

  const types = await invoke('atax_supabase_typescript_types_get', {account: 'WORK', project_ref: REF, included_schemas: 'public'}, owner, env, fetcher);
  assert.match(types.types, /export type Database/);
});
