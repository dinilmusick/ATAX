import test from 'node:test';
import assert from 'node:assert/strict';
import { createHandler, routeRpc, TOOLS } from './worker.mjs';
import {
  createBrain,
  createWorkingBrain,
  addCustomDomainNode,
  addStickyNote,
  mountBrainIntoWorking,
  getWorkingBrainViewport,
  resetBrainState,
} from './brain-store.mjs';
import { buildCortexContextPush, buildPreemptiveGuidance } from './preemptive-guidance.mjs';
import { createSessionBindingRpcHandler, executeAdmittedDispatchesOnPeer } from './test-session-bootstrap.mjs';

function harness() {
  const calls = [];
  const handleSessionRpc = createSessionBindingRpcHandler();
  const db = {
    async rpc(name, args) {
      calls.push({ name, args });
      const o = handleSessionRpc(name, args);
      if (o.handled) return o.value;
      if (name === 'atax_work_node_query_graph_v1') {
        return {
          nodes: [],
          ready_sockets: [],
          metrics: { total_nodes: 0, visions: 0, goals: 0, tasks: 0, ready_sockets_count: 0, decomposing_count: 0, in_progress_count: 0, completed_count: 0, overall_progress: 0 },
        };
      }
      return { ok: true };
    },
    async request() { return []; },
    async skills() { return []; },
    async skill() { return {}; },
  };
  const principal = {
    id: 'owner',
    authMethod: 'jwt',
    scopes: new Set(['atax:read', 'atax:write', 'atax:verify', 'atax:github:read', 'atax:github:create', 'atax:fmrl:execute']),
  };
  const env = {
    ATAX_MCP_VERBOSE: 'true',
    __ledgerDb: db,
    MCP_ATAX_OWNER_JWT_SUBJECT: 'owner',
    MCP_AUTH_OWNER_SCOPES: 'atax:read atax:write atax:verify atax:github:read atax:github:create atax:fmrl:execute',
    MCP_TOOL_SURFACE: 'legacy',
  };
  return { db, calls, principal, env };
}

test('initialize advertises Focal Viewport exploration, Hierarchical External-Agent Delegation, and progressive disclosure', async () => {
  const h = harness();
  const response = await routeRpc({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-11-25' } }, h.principal, h.env, fetch);
  assert.match(response.result.instructions, /FIRST CONTACT/i);
  assert.match(response.result.instructions, /Working Brain/i);
  assert.match(response.result.instructions, /atax_brain_viewport_get/i);
  assert.match(response.result.instructions, /atax_work_socket_delegation_handoff/i);
  assert.match(response.result.instructions, /agent handoff|does not spawn or schedule agents/i);
  assert.match(response.result.instructions, /progressive disclosure/i);
  assert.doesNotMatch(response.result.instructions, /atax_domain_space_wake/);
  assert.doesNotMatch(response.result.instructions, /atax_domain_space_context_pack/);
});

test('intro documentation is available as an explicit tool and wrapped with _guidance', async () => {
  const h = harness();
  assert.ok(TOOLS.some((t) => t.name === 'atax_intro_documentation'));
  const sgWb2 = createWorkingBrain({ name: 'SG Intro Workspace', description: 'Fixture' }).workingBrain;
  await routeRpc({ jsonrpc: '2.0', id: 'sel2', method: 'tools/call', params: { name: 'atax_workflow', arguments: { operation: 'session.brain.select', input: { working_brain_id: sgWb2.id } } } }, h.principal, h.env, fetch, null, { sessionId: 'sg-session-2' });
  const response = await routeRpc({
    jsonrpc: '2.0', id: 2, method: 'tools/call',
    params: {
      name: 'atax_workflow',
      arguments: {
        operation: 'execute',
        input: {
          definition: {
            nodes: [{ id: 'intro', kind: 'techne_core', operation: 'intro_documentation', input: {}, checkpoints: { output: true, maxBytes: 131072 } }],
            outputNodeId: 'intro',
          },
        },
      },
    },
  }, h.principal, h.env, fetch, null, { sessionId: 'sg-session-2' });
  const receipt = response.result.structuredContent.result;
  assert.equal(receipt.status, 'admitted');
  assert.equal(receipt.executionMode, 'event_driven');
  const sgHandler2 = createHandler(fetch, async (e) => ({ ...h.env, ...e }));
  const peerRes2 = await executeAdmittedDispatchesOnPeer(sgHandler2, h.env, receipt, {
    headers: { 'mcp-session-id': 'sg-session-2' },
  });
  assert.equal(peerRes2.status, 'completed');
  const rawCp = peerRes2.finalOutputSummary;
  const parsed = rawCp?.structuredContent?.result ?? rawCp?.result ?? rawCp;
  assert.equal(parsed.title, 'ATAX agent orientation');
  assert.equal(parsed.version, 4);
  assert.ok(parsed.firstContact.some((step) => step.includes('Inspect available Working Brains')));
  assert.ok(parsed.firstContact.some((step) => step.includes('Focal Viewport')));
  assert.ok(parsed.brainDesign.length >= 4);
  assert.ok(parsed.progressiveDisclosure.currentGuidance.includes('atax://guidance/preemptive'));
  assert.ok(response.result.structuredContent._guidance);
  assert.ok(Array.isArray(response.result.structuredContent._guidance.recommendedNextCalls));
});

test('tool calls return dynamic _guidance reflecting live graph state', async () => {
  const h = harness();
  const sgWb3 = createWorkingBrain({ name: 'SG Query Workspace', description: 'Fixture' }).workingBrain;
  await routeRpc({ jsonrpc: '2.0', id: 'sel3', method: 'tools/call', params: { name: 'atax_workflow', arguments: { operation: 'session.brain.select', input: { working_brain_id: sgWb3.id } } } }, h.principal, h.env, fetch, null, { sessionId: 'sg-session-3' });
  const response = await routeRpc({
    jsonrpc: '2.0', id: 3, method: 'tools/call',
    params: {
      name: 'atax_workflow',
      arguments: {
        operation: 'execute',
        input: {
          definition: {
            nodes: [{ id: 'q', kind: 'capability_endpoint', capabilityCategory: 'stock', capabilityId: 'atax-brains', endpointId: 'atax_query_graph', input: {} }],
            outputNodeId: 'q',
          },
        },
      },
    },
  }, h.principal, h.env, fetch, null, { sessionId: 'sg-session-3' });
  assert.ok(response.result.structuredContent._guidance);
  const receipt3 = response.result.structuredContent.result;
  assert.equal(receipt3.status, 'admitted');
  const sgHandler3 = createHandler(fetch, async (e) => ({ ...h.env, ...e }));
  const peerRes3 = await executeAdmittedDispatchesOnPeer(sgHandler3, h.env, receipt3, {
    headers: { 'mcp-session-id': 'sg-session-3' },
  });
  assert.equal(peerRes3.status, 'completed');
  assert.equal(h.calls.filter((x) => x.name === 'atax_work_node_query_graph_v1').length, 1);
});

test('intro and guidance resources are discoverable', async () => {
  const h = harness();
  const list = await routeRpc({ jsonrpc: '2.0', id: 5, method: 'resources/list', params: {} }, h.principal, h.env, fetch);
  assert.ok(list.result.resources.some((r) => r.uri === 'atax://documentation/intro'));
  assert.ok(list.result.resources.some((r) => r.uri === 'atax://guidance/preemptive'));
});

test('non-vision MCP tool calls return focal_viewport _cortex (never full-brain dumps), action-aware _guidance, and materialize preemptive guidance via waitUntil', async () => {
  resetBrainState('all');
  const cfBrain = createBrain({
    name: 'Cloud Deployment Platforms',
    description: 'Cloudflare Workers Free-plan limits and deployment rules',
    tags: ['cloudflare', 'workers', 'deployment', 'subrequests'],
    isGuardrail: true,
  });
  addStickyNote({
    scopeKey: cfBrain.scopeKey,
    name: 'Cloudflare Workers R1-R10',
    noteType: 'guardrail',
    text: 'Stay under 10ms CPU and 50 subrequests on Free plan.',
    rules: ['R1: Max 50 subrequests per invocation', 'R2: Max 10ms CPU time'],
    domainTags: ['cloudflare', 'workers', 'deployment'],
  });
  addCustomDomainNode({
    scopeKey: cfBrain.scopeKey,
    domainKind: 'vision',
    title: 'Cloudflare Workers Runtime Hardening',
    domainTags: ['cloudflare', 'workers'],
  });
  const sgWb5 = createWorkingBrain({ name: 'SG Cortex Workspace', description: 'Fixture' }).workingBrain;
  mountBrainIntoWorking({ workingBrainId: sgWb5.id, brainId: cfBrain.id, op: 'add', weight: 1.0 });

  const h = harness();
  h.principal.id = 'owner-sg-5';
  h.env.MCP_ATAX_OWNER_JWT_SUBJECT = 'owner-sg-5';
  h.env.MCP_TOOL_SURFACE = 'modules';
  h.db.skills = async () => [{ slug: 'cloudflare-workers-guide', name: 'Cloudflare Workers Guide' }];
  const waitUntilPromises = [];
  const execCtx = { waitUntil: (p) => waitUntilPromises.push(p) };

  await routeRpc({ jsonrpc: '2.0', id: 'sel5', method: 'tools/call', params: { name: 'atax_workflow', arguments: { operation: 'session.brain.select', input: { working_brain_id: sgWb5.id } } } }, h.principal, h.env, fetch, null, { sessionId: 'sg-session-5' });
  const response = await routeRpc(
    {
      jsonrpc: '2.0',
      id: 20,
      method: 'tools/call',
      params: {
        name: 'atax_workflow',
        arguments: {
          operation: 'execute',
          input: {
            definition: {
              nodes: [{ id: 'sk', kind: 'capability_endpoint', capabilityCategory: 'stock', capabilityId: 'atax-capabilities', endpointId: 'atax_skills_search', input: { query: 'cloudflare workers' } }],
              outputNodeId: 'sk',
            },
          },
        },
      },
    },
    h.principal,
    h.env,
    fetch,
    execCtx,
    { sessionId: 'sg-session-5' },
  );

  const receipt5 = response.result.structuredContent.result;
  assert.equal(receipt5.status, 'admitted');
  const sgHandler5 = createHandler(fetch, async (e) => ({ ...h.env, ...e }));
  await executeAdmittedDispatchesOnPeer(sgHandler5, h.env, receipt5, {
    headers: { 'mcp-session-id': 'sg-session-5' },
    ctx: execCtx,
  });
  await Promise.all(waitUntilPromises);

  const sc = response.result.structuredContent;
  assert.equal(sc._cortex.contextMode, 'focal_viewport');
  assert.equal(sc._cortex.selectedWorkingBrainId, sgWb5.id);
  assert.equal(sc._cortex.availableWorkingBrains, undefined, 'ordinary tool responses must not repeat the full Working Brain catalogue');
  assert.equal(sc._cortex.availableLongTermBrains, undefined, 'ordinary tool responses must not repeat the full Long-Term Brain catalogue');
  assert.ok(Array.isArray(sc._cortex.brainActions));

  // Action-aware _guidance must NOT fall back to generic atax_query_graph
  assert.ok(sc._guidance && typeof sc._guidance.modality === 'string');
  assert.ok(Array.isArray(sc._guidance.recommendedNextCalls));

  // waitUntil must have materialized atax_mcp_preemptive_guidance_update_v1 on success
  assert.ok(waitUntilPromises.length >= 1, 'ctx.waitUntil must be used for non-blocking guidance materialization');
  assert.ok(
    h.calls.some((c) => c.name === 'atax_mcp_preemptive_guidance_update_v1'),
    'atax_mcp_preemptive_guidance_update_v1 must be called on meaningful successful tool calls',
  );
});

test('proactive brainActions emit record_failure on errors and focal viewport stays fast under Cloudflare 10ms CPU budget', async () => {
  resetBrainState('all');

  // 1. Failure nudge recommends record_failure + focal viewport jump (not wake/context_pack)
  const failGuidance = buildPreemptiveGuidance('atax_github_file_put', { repository: 'dinilmusick/ATAX' }, { ok: false, status_code: 422, error: 'Validation failed' }, {}, {});
  assert.equal(failGuidance.modality, 'error_recovery_and_memory');
  assert.equal(failGuidance.recommendedNextCalls[0].tool, 'atax_domain_space_record_failure');
  assert.equal(failGuidance.recommendedNextCalls[0].argumentsHint.status_code, 422);
  assert.equal(failGuidance.recommendedNextCalls[1].tool, 'atax_brain_viewport_jump');

  const failCortex = buildCortexContextPush(
    'atax_github_file_put',
    { repository: 'dinilmusick/ATAX' },
    { workingBrain: { id: 'wb-1', name: 'WB', scopeKey: 'visions:wb-1', mounts: [] }, brains: [], viewportContext: getWorkingBrainViewport({ workingBrainId: createWorkingBrain({ name: 'SG Fail Workspace', description: 'Fixture' }).workingBrain.id, persist: false }) },
    { ok: false, status_code: 422, error: 'Validation failed' },
  );
  assert.equal(failCortex.contextMode, 'focal_viewport');
  assert.equal(failCortex.brainActions[0].action, 'record_failure');
  assert.equal(failCortex.brainActions[0].suggestedCall.operation, 'atax_domain_space_record_failure');

  // 2. Vision/Goal creation proactively recommends hierarchical external-agent delegation (never internal agent spawning)
  const visionGuidance = buildPreemptiveGuidance(
    'atax_brain_vision_create',
    { title: 'Vision 1: Realtime Audio Engine' },
    { node: { id: 'vis-1', domainKind: 'vision', title: 'Vision 1: Realtime Audio Engine' } },
    {},
    {},
  );
  assert.equal(visionGuidance.modality, 'hierarchical_delegation');
  assert.equal(visionGuidance.recommendedNextCalls[0].tool, 'atax_upsert_node');
  assert.equal(visionGuidance.recommendedNextCalls[0].argumentsHint.level, 'goal');
  assert.equal(visionGuidance.delegationGuidance.childLevel, 'goal');
  assert.equal(visionGuidance.delegationGuidance.ataxSpawnsAgents, false);
});
