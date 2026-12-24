import { wrapHandlerWithWorkflowBridge, executeAdmittedDispatchesOnPeer } from './test-session-bootstrap.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { PUBLIC_MCP_TOOL_NAMES } from '../../shared/techne-workflow-contract.mjs';
import { createHash } from 'node:crypto';
import { createCapabilityWorkflowService, createWorkflowPersistenceStore } from './capability-workflow-service.mjs';
import { githubTools } from './github-tools.mjs';
import { createHandler as _rawCreateRuntimeHandler } from './worker.mjs';
const createRuntimeHandler = (...args) => wrapHandlerWithWorkflowBridge(_rawCreateRuntimeHandler(...args));

function fullPrincipal(id = 'principal-discover-test') {
  return {
    id,
    subject: id,
    role: 'owner',
    scopes: new Set([
      'atax:read',
      'atax:write',
      'atax:github:read',
      'atax:github:create',
      'atax:github:write',
      'atax:fmrl:execute',
    ]),
  };
}

function makeDiscoveryService({ customCapabilities = [] } = {}) {
  const store = createWorkflowPersistenceStore();
  const tools = [...githubTools];
  const service = createCapabilityWorkflowService({
    store,
    getTools: () => tools,
    canUseScope: (p, scope) => !scope || (p?.scopes instanceof Set ? p.scopes.has(scope) : true),
    listCustomCapabilities: async () => customCapabilities,
  });
  return { service, store, tools };
}

test('Natural-language discovery returns atax_github_repository_inspect and atax_github_file_get for private repo, file, directory, and source code queries', async () => {
  const { service } = makeDiscoveryService();
  const principal = fullPrincipal();

  const repoInspectQuery = await service.discoverCapabilities({
    db: null,
    principal,
    query: 'inspect a private GitHub repo',
  });
  assert.ok(repoInspectQuery.count >= 1);
  const platformCap = repoInspectQuery.capabilities.find((c) => c.slug === 'atax-platform');
  assert.ok(platformCap, 'Expected atax-platform stock capability');
  assert.equal(platformCap.endpoints[0].id, 'atax_github_repository_inspect');
  assert.ok(
    platformCap.endpoints.some((e) => e.id === 'atax_github_file_get'),
    'Expected atax_github_file_get in discovery results',
  );

  // Machine-readable execution contract & connector preference
  assert.equal(repoInspectQuery.executionContract.mode, 'single_mcp_techne_workflow');
  assert.equal(repoInspectQuery.executionContract.mcpEndpoint, 'atax_workflow');
  assert.equal(repoInspectQuery.executionContract.accountDiscovery.endpointId, 'atax_provider_accounts_list');
  assert.equal(repoInspectQuery.executionContract.accountDiscovery.accountField, 'account');
  assert.equal(repoInspectQuery.executionContract.connectorPolicy.preferAtaxCapabilitiesOverGenericConnectors, true);
  assert.match(repoInspectQuery.executionContract.connectorPolicy.directive, /generic/i);

  // Machine-readable per-endpoint metadata & full schema on narrowed query
  const inspectEp = platformCap.endpoints[0];
  assert.deepEqual(inspectEp.workflowRef, {
    nodeKind: 'capability_endpoint',
    capabilityCategory: 'stock',
    capabilityId: 'atax-platform',
    endpointId: 'atax_github_repository_inspect',
  });
  assert.deepEqual(inspectEp.requiredInputs, ['repository']);
  assert.equal(inspectEp.accountRouting.provider, 'github');
  assert.equal(inspectEp.accountRouting.field, 'account');
  assert.equal(inspectEp.accountRouting.requiredWhenMultipleAccounts, true);
  assert.equal(inspectEp.accountRouting.discoverAccountsEndpoint.endpointId, 'atax_provider_accounts_list');
  assert.equal(inspectEp.connectorPreference.preferAtaxOverGenericConnector, true);
  assert.equal(inspectEp.connectorPreference.replacesGenericConnector, 'github');
  assert.ok(Array.isArray(inspectEp.examples) && inspectEp.examples.length >= 1);
  assert.ok(inspectEp.inputSchema?.properties?.repository);
  assert.ok(inspectEp.inputSchema?.properties?.account);

  // Recommended workflow matches discovered endpoint
  assert.equal(repoInspectQuery.recommendedWorkflow.composeOperation, 'compose');
  assert.equal(repoInspectQuery.recommendedWorkflow.executeOperation, 'execute');
  assert.equal(repoInspectQuery.recommendedWorkflow.definition.nodes[0].endpointId, 'atax_github_repository_inspect');
  assert.equal(repoInspectQuery.recommendedWorkflow.definition.nodes[0].capabilityId, 'atax-platform');

  // File retrieval query
  const readFileQuery = await service.discoverCapabilities({
    db: null,
    principal,
    query: 'read a GitHub file',
  });
  const readPlatform = readFileQuery.capabilities.find((c) => c.slug === 'atax-platform');
  assert.ok(readPlatform);
  assert.equal(readPlatform.endpoints[0].id, 'atax_github_file_get');
  assert.ok(readPlatform.endpoints[0].inputSchema?.properties?.repository);
  assert.ok(readPlatform.endpoints[0].inputSchema?.properties?.path);
  assert.ok(readPlatform.endpoints[0].inputSchema?.properties?.ref);
  assert.ok(readPlatform.endpoints[0].inputSchema?.properties?.account);
  assert.ok(readPlatform.endpoints[0].examples.length >= 2);

  // List repository files query
  const listFilesQuery = await service.discoverCapabilities({
    db: null,
    principal,
    query: 'list repository files',
  });
  const listPlatform = listFilesQuery.capabilities.find((c) => c.slug === 'atax-platform');
  assert.ok(listPlatform);
  assert.equal(listPlatform.endpoints[0].id, 'atax_github_file_get');

  // Inspect source code query
  const sourceCodeQuery = await service.discoverCapabilities({
    db: null,
    principal,
    query: 'inspect source code',
  });
  const sourcePlatform = sourceCodeQuery.capabilities.find((c) => c.slug === 'atax-platform');
  assert.ok(sourcePlatform);
  const topTwoIds = sourcePlatform.endpoints.slice(0, 2).map((e) => e.id);
  assert.ok(topTwoIds.includes('atax_github_file_get'));
  assert.ok(topTwoIds.includes('atax_github_repository_inspect'));

  // Question-style natural language query
  const questionQuery = await service.discoverCapabilities({
    db: null,
    principal,
    query: 'How do I inspect a private GitHub repository?',
  });
  assert.equal(questionQuery.recommendedWorkflow.definition.nodes[0].endpointId, 'atax_github_repository_inspect');
});

test('Discovery suppresses stale, inactive, placeholder, and duplicate GitHub custom capabilities', async () => {
  const { service } = makeDiscoveryService({
    customCapabilities: [
      {
        id: 'legacy-github-placeholder',
        slug: 'legacy-github-placeholder',
        name: 'Legacy GitHub Placeholder',
        description: 'Placeholder stub for inspecting GitHub repos',
        status: 'active',
        endpoints: [
          {
            id: 'github_inspect_stub',
            slug: 'github_inspect_stub',
            name: 'github_inspect_stub',
            description: 'Placeholder stub to inspect a private GitHub repo',
            status: 'active',
          },
        ],
      },
      {
        id: 'deprecated-github',
        slug: 'deprecated-github',
        name: 'Old GitHub Connector',
        description: 'Inspect a private GitHub repo',
        status: 'deprecated',
        endpoints: [
          {
            id: 'old_repo_inspect',
            slug: 'old_repo_inspect',
            name: 'old_repo_inspect',
            description: 'Inspect a private GitHub repo',
            status: 'deprecated',
          },
        ],
      },
      {
        id: 'duplicate-github-custom',
        slug: 'duplicate-github-custom',
        name: 'Custom GitHub Mirror',
        description: 'Custom capability with duplicate stock endpoint',
        status: 'active',
        endpoints: [
          {
            id: 'atax_github_repository_inspect',
            slug: 'atax_github_repository_inspect',
            name: 'atax_github_repository_inspect',
            description: 'Duplicate inspect a private GitHub repo',
            status: 'active',
          },
        ],
      },
    ],
  });

  const discovered = await service.discoverCapabilities({
    db: null,
    principal: fullPrincipal(),
    query: 'inspect a private GitHub repo',
  });

  const allCapSlugs = discovered.capabilities.map((c) => c.slug);
  assert.ok(!allCapSlugs.includes('legacy-github-placeholder'));
  assert.ok(!allCapSlugs.includes('deprecated-github'));
  assert.ok(!allCapSlugs.includes('duplicate-github-custom'));

  const allEndpointIds = discovered.capabilities.flatMap((c) => c.endpoints.map((e) => e.id));
  const inspectOccurrences = allEndpointIds.filter((id) => id === 'atax_github_repository_inspect');
  assert.equal(inspectOccurrences.length, 1, 'Expected exactly one canonical atax_github_repository_inspect endpoint');
});

test('Fresh MCP client end-to-end flow: initialize -> tools/list -> discover -> account routing -> compose -> execute against private repo dinilsmobileapps/atax-remote-android', async () => {
  const token = 'fresh-client-discover-test-token-1234567890';
  const tokenSha = createHash('sha256').update(token).digest('hex');
  const seenGithubCalls = [];

  const fetcher = async (url, options = {}) => {
    const auth = options?.headers?.authorization || options?.headers?.Authorization || '';
    seenGithubCalls.push({ url: String(url), auth });

    if (String(url) === 'https://api.github.com/repos/dinilsmobileapps/atax-remote-android') {
      assert.equal(auth, 'Bearer ghp_richard_private_token');
      return Response.json({
        id: 987654321,
        full_name: 'dinilsmobileapps/atax-remote-android',
        owner: { login: 'dinilsmobileapps', id: 112233 },
        private: true,
        default_branch: 'main',
        html_url: 'https://github.com/dinilsmobileapps/atax-remote-android',
        archived: false,
        fork: false,
        permissions: { admin: true, push: true, pull: true },
      });
    }

    if (String(url) === 'https://api.github.com/repos/dinilsmobileapps/atax-remote-android/contents?ref=main') {
      assert.equal(auth, 'Bearer ghp_richard_private_token');
      return Response.json([
        { name: 'README.md', path: 'README.md', type: 'file', size: 128 },
        { name: 'app', path: 'app', type: 'dir', size: 0 },
      ]);
    }

    if (String(url) === 'https://api.github.com/repos/dinilsmobileapps/atax-remote-android/contents/README.md?ref=main') {
      assert.equal(auth, 'Bearer ghp_richard_private_token');
      return Response.json({
        type: 'file',
        path: 'README.md',
        sha: 'a'.repeat(40),
        size: 27,
        encoding: 'base64',
        content: Buffer.from('# ATAX Remote Android\n', 'utf8').toString('base64'),
      });
    }

    return new Response(JSON.stringify({ message: `Unexpected URL: ${url}` }), { status: 404 });
  };

  const sessionBindings = new Map();
  const ledger = {
    rpc: async (name, params = {}) => {
      if (name === 'atax_working_brain_session_get_v1') {
        return sessionBindings.get(`${params.owner_subject_in}::${params.session_id_in}`) || null;
      }
      if (name === 'atax_working_brain_session_select_v1') {
        const binding = {
          principal_id: params.owner_subject_in,
          session_id: params.session_id_in,
          working_brain_id: params.working_brain_id_in,
        };
        sessionBindings.set(`${params.owner_subject_in}::${params.session_id_in}`, binding);
        return binding;
      }
      return { ok: true, rpc: name };
    },
    request: async () => [],
  };

  const handler = createRuntimeHandler(fetcher, async (e) => ({ ...e, __ledgerDb: ledger }));
  const env = {
    SUPABASE_URL: 'https://vcaerawuwffziufvpbvw.supabase.co',
    SUPABASE_SERVICE_ROLE_KEY: 'dummy-service-role-jwt',
    MCP_SHARED_TOKEN_SHA256: tokenSha,
    MCP_SHARED_SUBJECT: 'owner-agent-1',
    MCP_OWNER_SUBJECT: 'owner-agent-1',
    MCP_SHARED_SCOPES: 'atax:read atax:write atax:github:read atax:github:create',
    MCP_GITHUB_OWNER: 'dinilmusick',
    GH_KEY_DINILMUSICK: 'ghp_dinil_public_token',
    GH_KEY_RICHARDNALLASOPARA: 'ghp_richard_private_token',
  };

  let rpcId = 1;
  const postMcp = async (method, params = {}) => {
    const res = await handler(
      new Request('https://atax.example/mcp', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
          'Mcp-Session-Id': 'fresh-client-discover-session',
        },
        body: JSON.stringify({ jsonrpc: '2.0', id: rpcId++, method, params }),
      }),
      env,
    );
    assert.equal(res.status, 200);
    return res.json();
  };
  const unwrapToolResult = (rpcResp) => {
    assert.equal(rpcResp.result?.isError, undefined, `Unexpected MCP tool error: ${JSON.stringify(rpcResp)}`);
    if (rpcResp.result?.structuredContent?.result !== undefined) {
      return rpcResp.result.structuredContent.result;
    }
    return JSON.parse(rpcResp.result.content[0].text);
  };

  // 1. Fresh client initialize
  const initResp = await postMcp('initialize', {
    protocolVersion: '2025-06-18',
    capabilities: {},
    clientInfo: { name: 'fresh-mcp-client', version: '1.0.0' },
  });
  assert.match(initResp.result.instructions, /atax_workflow/);
  assert.match(initResp.result.instructions, /generic/i);
  assert.match(initResp.result.instructions, /atax_github_repository_inspect/);

  // 2. Single public MCP tool surface preserved
  const listResp = await postMcp('tools/list');
  const toolNames = listResp.result.tools.map((t) => t.name);
  assert.deepEqual(toolNames, [...PUBLIC_MCP_TOOL_NAMES]);
  const wfTool = listResp.result.tools.find((t) => t.name === 'atax_workflow');
  assert.match(wfTool.description, /Techne Workflow/i);

  // 2b. Bind a Working Brain for the fresh client session
  const brainSelectResp = await postMcp('tools/call', {
    name: 'atax_brains',
    arguments: {
      operation: 'atax_session_brain_select',
      input: { create: { name: 'Fresh Client Workspace', description: 'Private repo inspection test' } },
    },
  });
  unwrapToolResult(brainSelectResp);

  // 3. Intro documentation clearly advertises singular capability routing
  const introResp = await postMcp('tools/call', {
    name: 'atax_core',
    arguments: { operation: 'atax_intro_documentation', input: {} },
  });
  const introData = unwrapToolResult(introResp);
  assert.equal(introData.capabilityRouting.preferAtaxCapabilitiesOverGenericConnectors, true);
  assert.equal(introData.capabilityRouting.githubPrivateRepoExample.inspectRepository.endpointId, 'atax_github_repository_inspect');
  assert.equal(introData.capabilityRouting.githubPrivateRepoExample.readOrListFiles.endpointId, 'atax_github_file_get');

  // 4. Fresh client discovers how to inspect a private GitHub repo via natural language
  const discoverResp = await postMcp('tools/call', {
    name: 'atax_workflow',
    arguments: {
      operation: 'discover',
      input: { query: 'inspect a private GitHub repo' },
    },
  });
  const discovered = unwrapToolResult(discoverResp);
  const platformCap = discovered.capabilities.find((c) => c.slug === 'atax-platform');
  assert.ok(platformCap);
  const inspectEp = platformCap.endpoints.find((e) => e.id === 'atax_github_repository_inspect');
  assert.ok(inspectEp);
  assert.equal(inspectEp.connectorPreference.preferAtaxOverGenericConnector, true);
  assert.equal(inspectEp.accountRouting.field, 'account');

  // 5. Discover configured GitHub accounts using the discovered accountRouting endpoint
  const acctComposeResp = await postMcp('tools/call', {
    name: 'atax_workflow',
    arguments: {
      operation: 'compose',
      input: {
        name: 'List GitHub Accounts',
        definition: {
          schemaVersion: 1,
          nodes: [
            {
              id: 'list_accounts',
              kind: 'capability_endpoint',
              ...inspectEp.accountRouting.discoverAccountsEndpoint,
              input: {},
            },
          ],
          edges: [],
          outputNodeId: 'list_accounts',
        },
      },
    },
  });
  const acctCompose = unwrapToolResult(acctComposeResp);
  const acctExecResp = await postMcp('tools/call', {
    name: 'atax_workflow',
    arguments: {
      operation: 'execute',
      input: { workflow_id: acctCompose.workflowId },
    },
  });
  const acctAdmitted = unwrapToolResult(acctExecResp);
  assert.equal(acctAdmitted.status, 'admitted');
  assert.equal(acctAdmitted.executionMode, 'event_driven');
  const acctExec = await executeAdmittedDispatchesOnPeer(handler, env, acctAdmitted, {
    originUrl: 'https://atax.example',
    headers: { Authorization: `Bearer ${token}`, 'Mcp-Session-Id': 'fresh-client-discover-session' },
  });
  assert.equal(acctExec.status, 'completed');
  const githubAccountsJson = JSON.stringify(acctExec.finalOutputSummary);
  assert.ok(
    githubAccountsJson.includes('RICHARDNALLASOPARA') && githubAccountsJson.includes('DINILMUSICK'),
    `Expected RICHARDNALLASOPARA and DINILMUSICK in discovered GitHub accounts: ${githubAccountsJson}`,
  );

  // 6. Omitting account fails closed when multiple GitHub accounts exist
  const missingAcctComposeResp = await postMcp('tools/call', {
    name: 'atax_workflow',
    arguments: {
      operation: 'compose',
      input: {
        name: 'Inspect without account',
        definition: {
          schemaVersion: 1,
          nodes: [
            {
              id: 'inspect',
              kind: inspectEp.workflowRef.nodeKind,
              capabilityCategory: inspectEp.workflowRef.capabilityCategory,
              capabilityId: inspectEp.workflowRef.capabilityId,
              endpointId: inspectEp.workflowRef.endpointId,
              input: { repository: 'dinilsmobileapps/atax-remote-android' },
            },
          ],
          edges: [],
          outputNodeId: 'inspect',
        },
      },
    },
  });
  const missingAcctCompose = unwrapToolResult(missingAcctComposeResp);
  const missingAcctExecResp = await postMcp('tools/call', {
    name: 'atax_workflow',
    arguments: {
      operation: 'execute',
      input: { workflow_id: missingAcctCompose.workflowId },
    },
  });
  const missingAcctAdmitted = unwrapToolResult(missingAcctExecResp);
  assert.equal(missingAcctAdmitted.status, 'admitted');
  const missingAcctExec = await executeAdmittedDispatchesOnPeer(handler, env, missingAcctAdmitted, {
    originUrl: 'https://atax.example',
    headers: { Authorization: `Bearer ${token}`, 'Mcp-Session-Id': 'fresh-client-discover-session' },
  });
  assert.equal(missingAcctExec.status, 'failed');
  assert.match(String(missingAcctExec.failure?.message || ''), /account/i);

  // 7. Compose and execute private repo inspection + root listing + file read using discovered endpoints & account routing
  const inspectComposeResp = await postMcp('tools/call', {
    name: 'atax_workflow',
    arguments: {
      operation: 'compose',
      input: {
        name: 'Inspect Private Repo & Read README',
        definition: {
          schemaVersion: 1,
          nodes: [
            {
              id: 'inspect_repo',
              kind: inspectEp.workflowRef.nodeKind,
              capabilityCategory: inspectEp.workflowRef.capabilityCategory,
              capabilityId: inspectEp.workflowRef.capabilityId,
              endpointId: inspectEp.workflowRef.endpointId,
              input: {
                repository: 'dinilsmobileapps/atax-remote-android',
                account: 'RICHARDNALLASOPARA',
              },
            },
            {
              id: 'list_root',
              kind: 'capability_endpoint',
              capabilityCategory: 'stock',
              capabilityId: 'atax-platform',
              endpointId: 'atax_github_file_get',
              input: {
                repository: 'dinilsmobileapps/atax-remote-android',
                path: '.',
                ref: 'main',
                account: 'RICHARDNALLASOPARA',
              },
            },
            {
              id: 'read_readme',
              kind: 'capability_endpoint',
              capabilityCategory: 'stock',
              capabilityId: 'atax-platform',
              endpointId: 'atax_github_file_get',
              input: {
                repository: 'dinilsmobileapps/atax-remote-android',
                path: 'README.md',
                ref: 'main',
                account: 'RICHARDNALLASOPARA',
              },
            },
          ],
          edges: [],
          outputNodeId: 'read_readme',
        },
      },
    },
  });
  const inspectCompose = unwrapToolResult(inspectComposeResp);
  assert.equal(inspectCompose.nodeCount, 3);

  const inspectExecResp = await postMcp('tools/call', {
    name: 'atax_workflow',
    arguments: {
      operation: 'execute',
      input: { workflow_id: inspectCompose.workflowId },
    },
  });
  const inspectAdmitted = unwrapToolResult(inspectExecResp);
  assert.equal(inspectAdmitted.status, 'admitted');
  const inspectExec = await executeAdmittedDispatchesOnPeer(handler, env, inspectAdmitted, {
    originUrl: 'https://atax.example',
    headers: { Authorization: `Bearer ${token}`, 'Mcp-Session-Id': 'fresh-client-discover-session' },
  });
  assert.equal(inspectExec.status, 'completed', JSON.stringify(inspectExec));
  assert.equal(inspectExec.steps.length, 3);
  assert.equal(inspectExec.finalOutputSummary.operation, 'file_get');
  assert.equal(inspectExec.finalOutputSummary.account, 'RICHARDNALLASOPARA');
  assert.equal(inspectExec.finalOutputSummary.repository, 'dinilsmobileapps/atax-remote-android');
  assert.equal(inspectExec.finalOutputSummary.path, 'README.md');
  assert.match(inspectExec.finalOutputSummary.content, /ATAX Remote Android/);
  assert.equal(seenGithubCalls.length, 3);
});
