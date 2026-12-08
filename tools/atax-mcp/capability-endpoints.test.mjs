import test from 'node:test';
import assert from 'node:assert/strict';
import {
  compressToCavemanSkillMd,
  countMarkdownWords,
  DEFINITION_ENDPOINT_SLUG,
  MAX_ENDPOINT_MARKDOWN_WORDS,
  normalizeCapabilityEndpoints,
  validateCapabilityEndpoint,
} from '../../shared/capability-endpoints.mjs';
import { capabilityTools } from './capability-tools.mjs';
import { unifiedTools } from './unified-tools.mjs';
import { resetVisualState, createCapabilityInStore } from './visual-store.mjs';

const byName = (list, name) => list.find((t) => t.name === name);

test('validateCapabilityEndpoint enforces mandatory SKILL.md <= 150 words and optional RULES.md <= 150 words', () => {
  assert.throws(
    () =>
      validateCapabilityEndpoint({
        slug: 'run-check',
        name: 'Run Check',
        skill_md: '',
        execution_kind: 'none',
      }),
    /mandatory/i
  );

  const tooLong = Array.from({ length: MAX_ENDPOINT_MARKDOWN_WORDS + 1 }, (_, i) => `w${i}`).join(' ');
  assert.throws(
    () =>
      validateCapabilityEndpoint({
        slug: 'run-check',
        name: 'Run Check',
        skill_md: tooLong,
        execution_kind: 'none',
      }),
    /exceeds maximum 150 words/i
  );

  assert.throws(
    () =>
      validateCapabilityEndpoint({
        slug: 'run-check',
        name: 'Run Check',
        skill_md: 'DO: check build. PASS if exit=0.',
        rules_md: tooLong,
        execution_kind: 'none',
      }),
    /RULES\.md exceeds maximum 150 words/i
  );

  const exact150 = Array.from({ length: 150 }, (_, i) => `tok${i}`).join(' ');
  const ok = validateCapabilityEndpoint({
    slug: 'run-check',
    name: 'Run Check',
    skill_md: exact150,
    rules_md: 'NO secrets. FAIL closed.',
    execution_kind: 'none',
  });
  assert.equal(countMarkdownWords(ok.skillMd), 150);
  assert.equal(ok.rulesMd, 'NO secrets. FAIL closed.');
  assert.equal(ok.executionKind, 'none');
});

test('validateCapabilityEndpoint enforces strict mutual exclusivity across script/repo/api/mcp and blocks multi-call arrays', () => {
  // Script + API together must fail
  assert.throws(
    () =>
      validateCapabilityEndpoint({
        slug: 'bad-mix',
        name: 'Bad Mix',
        skill_md: 'DO: mix script and api.',
        script: { entrypoint: 'run.mjs', language: 'node' },
        api: { method: 'GET', url_template: 'https://api.example.com/v1/status' },
      }),
    /mutually exclusive/i
  );

  // Two MCP calls array must fail
  assert.throws(
    () =>
      validateCapabilityEndpoint({
        slug: 'two-mcp',
        name: 'Two MCP',
        skill_md: 'DO: call two mcp tools.',
        execution_kind: 'mcp',
        execution_target: {
          server_uri: 'https://mcp.example.com/mcp',
          tool_name: 'tool_a',
          mcp_tools: ['tool_a', 'tool_b'],
        },
      }),
    /at most one execution call/i
  );

  // Conflicting keys inside execution_target must fail
  assert.throws(
    () =>
      validateCapabilityEndpoint({
        slug: 'conflict-target',
        name: 'Conflict Target',
        skill_md: 'DO: bad target.',
        execution_kind: 'script',
        execution_target: {
          entrypoint: 'scripts/a.py',
          url_template: 'https://api.example.com/x',
        },
      }),
    /mutually exclusive|conflicts|forbidden/i
  );

  // Definition endpoint cannot bind any execution target
  assert.throws(
    () =>
      validateCapabilityEndpoint({
        endpoint_role: 'definition',
        slug: 'definition',
        name: 'Cap Definition',
        skill_md: 'USE: cap summary.',
        execution_kind: 'api',
        url_template: 'https://api.example.com/x',
      }),
    /definition endpoint cannot bind/i
  );

  // Each single valid kind succeeds cleanly
  const scriptEp = validateCapabilityEndpoint({
    slug: 'run-script',
    name: 'Run Script',
    skill_md: 'RUN scripts/build.mjs.',
    execution_kind: 'script',
    execution_target: { entrypoint: 'scripts/build.mjs', language: 'node', function_name: 'build' },
  });
  assert.equal(scriptEp.executionKind, 'script');

  const repoEp = validateCapabilityEndpoint({
    slug: 'run-repo',
    name: 'Run Repo',
    skill_md: 'RUN repo op build.',
    execution_kind: 'repo',
    execution_target: { origin_url: 'https://github.com/org/repo', branch: 'main', operation_slug: 'build' },
  });
  assert.equal(repoEp.executionKind, 'repo');

  const apiEp = validateCapabilityEndpoint({
    slug: 'get-status',
    name: 'Get Status',
    skill_md: 'GET status json.',
    execution_kind: 'api',
    method: 'GET',
    url_template: 'https://api.example.com/v1/status',
  });
  assert.equal(apiEp.executionKind, 'api');

  const mcpEp = validateCapabilityEndpoint({
    slug: 'draw-board',
    name: 'Draw Board',
    skill_md: 'CALL tldraw create_shape.',
    execution_kind: 'mcp',
    execution_target: { server_uri: 'https://mcp.tldraw.com/mcp', tool_name: 'create_shape' },
  });
  assert.equal(mcpEp.executionKind, 'mcp');
});

test('normalizeCapabilityEndpoints always provides default caveman definition endpoint <= 150 words', () => {
  const longDesc = Array.from({ length: 200 }, (_, i) => `word${i}`).join(' ');
  const compressed = compressToCavemanSkillMd('Deploy', longDesc);
  assert.ok(countMarkdownWords(compressed) <= MAX_ENDPOINT_MARKDOWN_WORDS);

  const norm = normalizeCapabilityEndpoints({
    id: 'cap-1',
    slug: 'deploy',
    name: 'Deploy',
    description: longDesc,
    endpoints: [],
  });
  assert.equal(norm.definitionEndpoint.slug, DEFINITION_ENDPOINT_SLUG);
  assert.equal(norm.definitionEndpoint.endpointRole, 'definition');
  assert.equal(norm.definitionEndpoint.executionKind, 'none');
  assert.ok(countMarkdownWords(norm.definitionEndpoint.skillMd) <= MAX_ENDPOINT_MARKDOWN_WORDS);
  assert.equal(norm.endpoints.length, 1);
});

test('atax_capability_endpoint_register MCP tool validates standardized endpoints and rejects conflicts', async () => {
  resetVisualState();
  const upsert = byName(capabilityTools, 'atax_capability_upsert');
  const regEp = byName(capabilityTools, 'atax_capability_endpoint_register');
  const localDb = { __isLocalVisualOverlay: true };

  const created = await upsert.invoke(
    {
      slug: 'ci-runner',
      name: 'CI Runner',
      description: 'Run CI checks',
      definition_skill_md: '# ci-runner\nUSE: run build+lint+test on remote runner.',
    },
    localDb
  );
  assert.equal(created.status, 'ok');
  assert.equal(created.capability.definitionEndpoint.slug, 'definition');

  const epRes = await regEp.invoke(
    {
      capability: 'ci-runner',
      slug: 'dispatch-pipeline',
      name: 'Dispatch Pipeline',
      skill_md: 'POST pipeline trigger. PASS if status=201.',
      rules_md: 'NO secrets in payload.',
      execution_kind: 'api',
      method: 'POST',
      url_template: 'https://circleci.com/api/v2/project/gh/org/repo/pipeline',
    },
    localDb
  );
  assert.equal(epRes.status, 'ok');
  assert.equal(epRes.endpoint.executionKind, 'api');

  await assert.rejects(
    () =>
      regEp.invoke(
        {
          capability: 'ci-runner',
          slug: 'bad-dual',
          name: 'Bad Dual',
          skill_md: 'DO both.',
          script: { entrypoint: 'run.sh' },
          mcp: { server_uri: 'https://mcp.example.com/mcp', tool_name: 'run' },
        },
        localDb
      ),
    /mutually exclusive/i
  );
});

test('atax_capability_intent_resolve reads capabilities from Supabase ledger with zero hardcoded injection', async () => {
  resetVisualState();
  const resolveIntent = byName(unifiedTools, 'atax_capability_intent_resolve');

  // Empty DB returns 0 evaluated capabilities (no hardcoded CANONICAL_CAPABILITIES or fmrl-cloud-dev injected)
  const emptyDb = {
    async request() {
      return [];
    },
  };
  const emptyRes = await resolveIntent.invoke({ intent: 'deploy preview fmrl ci' }, emptyDb, {}, { env: {} });
  assert.equal(emptyRes.totalCatalogEvaluated, 0);
  assert.equal(emptyRes.matches.length, 0);

  // Seeded DB capability is resolved cleanly from ledger
  const seededDb = {
    async request(path) {
      if (path.startsWith('capabilities?')) {
        return [
          {
            id: 'cap-fmrl',
            slug: 'fmrl-cloud-dev',
            name: 'FMRL Cloud Dev',
            description: 'Zero-local-machine multi-cloud dev.',
            status: 'active',
            metadata: { routing_capability: 'ci_cd', providers: ['circleci', 'cloudflare'] },
          },
        ];
      }
      if (path.startsWith('capability_endpoints?')) {
        return [
          {
            id: 'ep-def',
            capability_id: 'cap-fmrl',
            slug: 'definition',
            name: 'FMRL Cloud Dev Definition',
            endpoint_role: 'definition',
            skill_md: '# fmrl-cloud-dev\nUSE: multi-cloud CI, preview deploy, DB branch, AI repair.',
            rules_md: null,
            execution_kind: 'none',
            execution_target: {},
          },
        ];
      }
      return [];
    },
  };
  const seededRes = await resolveIntent.invoke({ intent: 'fmrl multi-cloud ci preview deploy' }, seededDb, {}, { env: {} });
  assert.equal(seededRes.totalCatalogEvaluated, 1);
  assert.equal(seededRes.matches[0].slug, 'fmrl-cloud-dev');
  assert.equal(seededRes.matches[0].source, 'supabase_ledger');
});
