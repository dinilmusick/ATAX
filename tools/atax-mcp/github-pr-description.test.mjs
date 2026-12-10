import test from 'node:test';
import assert from 'node:assert/strict';
import { githubTools } from './github-tools.mjs';

const owner = { id: 'owner', authMethod: 'shared', scopes: ['atax:read', 'atax:write', 'atax:github:create'] };

const findTool = (name) => githubTools.find((t) => t.name === name);

test('PR description update supports replace, append, prepend, and head-SHA concurrency protection', async () => {
  const tool = findTool('atax_github_pull_request_description_update');
  assert.ok(tool);
  assert.equal(tool.inputSchema.additionalProperties, false);

  const env = {
    MCP_SHARED_SUBJECT: 'owner',
    MCP_SHARED_TOKEN_SHA256: 'test-hash',
    GH_KEY_PRIMARY: 'ghp-fixture-token-value',
  };

  let body = 'Existing description';
  const headSha = '0123456789abcdef0123456789abcdef01234567';
  const calls = [];
  const fakeFetch = async (url, init = {}) => {
    calls.push({ url, method: init.method || 'GET', body: init.body ? JSON.parse(init.body) : null });
    if (url === 'https://api.github.com/repos/dinilmusick/ATAX/pulls/2000' && (init.method || 'GET') === 'GET') {
      return Response.json({
        number: 2000,
        state: 'open',
        body,
        head: { sha: headSha },
        html_url: 'https://github.com/dinilmusick/ATAX/pull/2000',
      });
    }
    if (url === 'https://api.github.com/repos/dinilmusick/ATAX/pulls/2000' && init.method === 'PATCH') {
      body = JSON.parse(init.body).body;
      return Response.json({
        number: 2000,
        state: 'open',
        body,
        head: { sha: headSha },
        html_url: 'https://github.com/dinilmusick/ATAX/pull/2000',
      });
    }
    return new Response('unexpected: ' + url, { status: 500 });
  };

  const replaced = await tool.invoke(
    { repository: 'dinilmusick/ATAX', pull_number: 2000, body: 'Replacement', mode: 'replace', expected_head_sha: headSha },
    null,
    owner,
    { env, fetcher: fakeFetch }
  );
  assert.equal(replaced.description_length, 11);
  assert.equal(body, 'Replacement');

  const appended = await tool.invoke(
    { repository: 'dinilmusick/ATAX', pull_number: 2000, body: 'Appendix', mode: 'append', expected_head_sha: headSha },
    null,
    owner,
    { env, fetcher: fakeFetch }
  );
  assert.equal(body, 'Replacement\\n\\nAppendix');

  const prepended = await tool.invoke(
    { repository: 'dinilmusick/ATAX', pull_number: 2000, body: 'Summary', mode: 'prepend', expected_head_sha: headSha },
    null,
    owner,
    { env, fetcher: fakeFetch }
  );
  assert.equal(body, 'Summary\\n\\nReplacement\\n\\nAppendix');

  await assert.rejects(
    () => tool.invoke(
      { repository: 'dinilmusick/ATAX', pull_number: 2000, body: 'stale', expected_head_sha: 'ffffffffffffffffffffffffffffffffffffffff' },
      null,
      owner,
      { env, fetcher: fakeFetch }
    ),
    /Pull request head SHA mismatch/
  );

  assert.equal(calls.filter((c) => c.method === 'PATCH').length, 3);
});
