import test from 'node:test';
import assert from 'node:assert/strict';
import { TOOLS } from './worker.mjs';
import { skillTools } from './skill-tools.mjs';

test('executable skill MCP tools are exposed', () => {
  const names = new Set(TOOLS.map(tool => tool.name));
  for (const name of ['atax_skill_executable_spec', 'atax_skill_register', 'atax_skill_import_github']) assert.equal(names.has(name), true);
});

function fakeDb(calls) {
  return { rpc: async (name, params) => { calls.push({ name, params }); return { ok: true, rpc: name }; } };
}
function fakeCtx(responses) {
  const calls = [];
  return {
    calls,
    fetcher: async (input) => {
      const url = String(input);
      calls.push(url);
      const body = responses.find(r => url.includes(r.match));
      if (!body) return new Response('not found', { status: 404 });
      return new Response(body.body);
    },
  };
}

test('executable spec reads use the v2 canonical RPC', async () => {
  const calls = [];
  const result = await skillTools[0].invoke({ slug: 'pstack-interrogate' }, fakeDb(calls), {}, {});
  assert.equal(result.rpc, 'atax_mcp_skill_executable_spec_v2');
  assert.deepEqual(calls[0].params, { slug_in: 'pstack-interrogate' });
});

test('register rejects invalid slugs and missing instructions before any RPC', async (t) => {
  const calls = [];
  const db = fakeDb(calls);
  await assert.rejects(() => skillTools[1].invoke({ name: 'X', slug: 'Bad_Slug', instructions: 'do' }, db, {}, {}), /Invalid skill slug/);
  await assert.rejects(() => skillTools[1].invoke({ name: 'X', slug: 'ok-slug' }, db, {}, {}), /name and instructions are required/);
  await assert.rejects(() => skillTools[1].invoke({
    name: 'X', slug: 'ok-slug', instructions: 'do',
    assets: [{ path: '../escape', content: 'evil' }],
  }, db, {}, {}), /Invalid skill asset path/);
  assert.equal(calls.length, 0);
});

test('register normalizes assets with content hashes and posts the canonical payload', async () => {
  const calls = [];
  const result = await skillTools[1].invoke({
    name: 'P-Stack Interrogate',
    slug: 'pstack-interrogate',
    description: 'adversarial review',
    instructions: 'Review the change.',
    assets: [{ path: 'scripts/run.sh', content: 'echo hi', executable: true, mode: '755' }],
  }, fakeDb(calls), {}, {});
  assert.equal(result.rpc, 'atax_mcp_skill_register_v1');
  const payload = calls[0].params.payload;
  assert.equal(payload.slug, 'pstack-interrogate');
  assert.equal(payload.assets.length, 1);
  assert.equal(payload.assets[0].source_sha256, await crypto.subtle.digest('SHA-256', new TextEncoder().encode('echo hi')).then(d => [...new Uint8Array(d)].map(b => b.toString(16).padStart(2, '0')).join('')));
});

test('github import requires an immutable 40-character commit SHA', async () => {
  const calls = [];
  const ctx = fakeCtx([]);
  await assert.rejects(() => skillTools[2].invoke({ repository: 'backnotprop/pstack', revision: 'main', name: 'X', slug: 'x' }, fakeDb(calls), {}, ctx), /immutable 40-character commit SHA/);
  assert.equal(ctx.calls.length, 0);
  await assert.rejects(() => skillTools[2].invoke({ repository: 'not-a-repo', revision: 'a'.repeat(40), name: 'X', slug: 'x' }, fakeDb(calls), {}, ctx), /Invalid GitHub repository/);
});

test('github import fetches SKILL.md and assets, then registers the canonical payload', async () => {
  const calls = [];
  const ctx = fakeCtx([
    { match: 'SKILL.md', body: '---\nname: interrogate\ndescription: adversarial review\n---\nReview the change and prove findings with real runs.' },
    { match: 'scripts/run.sh', body: 'echo hi' },
  ]);
  const result = await skillTools[2].invoke({
    repository: 'backnotprop/pstack',
    revision: 'a'.repeat(40),
    name: 'P-Stack Interrogate',
    slug: 'pstack-interrogate',
    asset_paths: [{ path: 'scripts/run.sh', executable: true, mode: '755' }],
    license: 'MIT',
  }, fakeDb(calls), {}, ctx);
  assert.equal(ctx.calls.length, 2);
  assert.ok(ctx.calls[0].includes('/SKILL.md'));
  assert.ok(ctx.calls[1].includes('scripts/run.sh'));
  const payload = calls[0].params.payload;
  assert.equal(payload.slug, 'pstack-interrogate');
  assert.equal(payload.source.source_type, 'github');
  assert.equal(payload.source.repository, 'backnotprop/pstack');
  assert.equal(payload.metadata.immutable_revision, 'a'.repeat(40));
  assert.equal(payload.assets.length, 2);
  assert.equal(payload.assets[0].asset_type, 'instruction');
  assert.equal(payload.assets[1].executable, true);
  assert.ok(payload.assets[1].source_sha256);
  assert.equal(result.rpc, 'atax_mcp_skill_register_v1');
});
