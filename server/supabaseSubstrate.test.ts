import test from 'node:test';
import assert from 'node:assert/strict';
import { createSubstrateService, isLocalComputeWorkerOnline } from './supabaseSubstrate.ts';

function makeEnv() {
  return {
    ATAX_SUPABASE_URL: 'https://vcaerawuwffziufvpbvw.supabase.co',
    ATAX_SUPABASE_SECRET_KEY: 'sb_secret_mock_key_1234567890abcdef',
  };
}

test('getSystemsGraph queries Data API tables and maps subsystems, functions, relationships, and wormholes', async () => {
  const mockFetcher = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const headers = (init?.headers || {}) as Record<string, string>;
    assert.equal(headers.apikey, makeEnv().ATAX_SUPABASE_SECRET_KEY);
    assert.equal(headers.Authorization, `Bearer ${makeEnv().ATAX_SUPABASE_SECRET_KEY}`);

    if (url.includes('/rest/v1/universes?')) {
      return Response.json([
        { id: 'u1', universe_key: 'atax', name: 'ATAX', description: 'Control plane', status: 'active' },
      ]);
    }
    if (url.includes('/rest/v1/systems?')) {
      return Response.json([
        {
          id: 's1',
          universe_id: 'u1',
          system_key: 'ledger',
          parent_system_id: null,
          name: 'Ledger DB',
          system_type: 'database',
          description: 'Canonical ledger',
          status: 'active',
          parameters: { pool: 10 },
          context_version: 3,
        },
        {
          id: 's2',
          universe_id: 'u1',
          system_key: 'claims',
          parent_system_id: 's1',
          name: 'Atomic Claims',
          system_type: 'service',
          description: 'Socket lock',
          status: 'active',
          parameters: { rpc: 'claim_task' },
          context_version: 1,
        },
        {
          id: 's3',
          universe_id: 'u1',
          system_key: 'mcp',
          parent_system_id: null,
          name: 'MCP Worker',
          system_type: 'service',
          description: 'Edge MCP',
          status: 'active',
          parameters: {},
          context_version: 2,
        },
      ]);
    }
    if (url.includes('/rest/v1/system_functions?')) {
      return Response.json([
        {
          id: 'f1',
          system_id: 's1',
          function_key: 'claim_task',
          name: 'Claim Task',
          description: 'Claims socket',
          input_contract: { task_id: 'uuid' },
          output_contract: { lease: 'token' },
          status: 'active',
        },
      ]);
    }
    if (url.includes('/rest/v1/system_memories?')) {
      return Response.json([
        { system_id: 's1', memory_type: 'constraint' },
        { system_id: 's1', memory_type: 'note' },
        { system_id: 's1', memory_type: 'note' },
        { system_id: 's1', memory_type: 'note' },
      ]);
    }
    if (url.includes('/rest/v1/system_constraints?')) {
      return Response.json([{ system_id: 's1' }, { system_id: 's1' }]);
    }
    if (url.includes('/rest/v1/system_relationships?')) {
      return Response.json([
        {
          id: 'r1',
          source_system_id: 's3',
          target_system_id: 's1',
          relation_type: 'depends_on',
          description: 'Reads state',
        },
      ]);
    }
    if (url.includes('/rest/v1/system_wormholes?')) {
      return Response.json([
        {
          id: 'w1',
          source_system_id: 's1',
          target_system_id: 's3',
          status: 'active',
          sync_mode: 'bidirectional',
          description: '',
        },
      ]);
    }
    return Response.json([]);
  }) as typeof fetch;

  const svc = createSubstrateService(makeEnv(), mockFetcher);
  const res = await svc.getSystemsGraph();

  assert.equal(res.universes.length, 1);
  assert.equal(res.systems.length, 2);
  const ledger = res.systems.find((s) => s.id === 's1')!;
  assert.equal(ledger.universeName, 'ATAX');
  assert.equal(ledger.subsystems.length, 1);
  assert.equal(ledger.memoriesCount, 4);
  assert.equal(ledger.constraintsCount, 3);
  assert.equal(ledger.functions.length, 1);
  assert.equal(res.edges.length, 2);
  assert.ok(res.edges.some((e) => e.isWormhole));
});

test('getSystemsGraph falls back to agent_context_overview() RPC when direct REST SELECT fails', async () => {
  const mockFetcher = (async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.includes('/rest/v1/rpc/agent_context_overview')) {
      return Response.json({
        universes: [{ id: 'u1', universe_key: 'core', name: 'Core', status: 'active' }],
        systems: [
          {
            id: 'sys-rpc',
            system_key: 'sys-rpc',
            name: 'RPC System',
            system_type: 'service',
            status: 'active',
            description: 'From RPC',
            context_version: 2,
          },
        ],
        system_relationships: [],
        system_wormholes: [],
      });
    }
    return new Response('permission denied', { status: 403 });
  }) as typeof fetch;

  const svc = createSubstrateService(makeEnv(), mockFetcher);
  const res = await svc.getSystemsGraph();
  assert.equal(res.systems.length, 1);
  assert.equal(res.systems[0].name, 'RPC System');
});

test('getVisionsGoalsGraph excludes sensitive lease tokens, hashes agent IDs, and detects lease state', async () => {
  const futureExpiry = new Date(Date.now() + 600_000).toISOString();
  const pastExpiry = new Date(Date.now() - 600_000).toISOString();
  let capturedTaskUrl = '';

  const mockFetcher = (async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.includes('/rest/v1/visions?')) {
      return Response.json([
        {
          id: 'v1',
          vision_key: 'VIS-1',
          title: 'Live Vision',
          description: 'Vision desc',
          target: { type: 'system', id: 'ledger' },
          status: 'active',
        },
      ]);
    }
    if (url.includes('/rest/v1/vision_targets?')) {
      return Response.json([{ id: 'vt1', vision_id: 'v1', target: {}, label: 'Primary' }]);
    }
    if (url.includes('/rest/v1/vision_target_goals?')) {
      return Response.json([{ vision_target_id: 'vt1', goal_id: 'g1' }]);
    }
    if (url.includes('/rest/v1/goals?')) {
      return Response.json([
        {
          id: 'g1',
          goal_key: 'G-1',
          name: 'Goal One',
          description: 'Linked goal',
          status: 'in_progress',
          goal_type: 'feature',
          user_priority: 0.8,
          goal_loop_definition: { max_iterations: 4 },
          goal_loop_iteration: 1,
          system_id: 's1',
          created_at: '2026-11-20T00:00:00.000Z',
          deadline_at: futureExpiry,
        },
        {
          id: 'g2',
          goal_key: 'G-2',
          name: 'Standalone Goal',
          description: null,
          status: 'ready',
          goal_type: 'ops',
          user_priority: 0.5,
          goal_loop_definition: {},
          goal_loop_iteration: 0,
          system_id: null,
          created_at: '2026-11-21T00:00:00.000Z',
          deadline_at: null,
        },
      ]);
    }
    if (url.includes('/rest/v1/systems?')) {
      return Response.json([{ id: 's1', system_key: 'ledger', name: 'Ledger DB' }]);
    }
    if (url.includes('/rest/v1/tasks?')) {
      capturedTaskUrl = url;
      return Response.json([
        {
          id: 't1',
          task_key: 'T-1',
          goal_id: 'g1',
          task_name: 'Valid Lease Task',
          task_type: 'implementation',
          status: 'running',
          verification_status: 'not_started',
          priority: 1,
          started_at: '2026-11-23T05:00:00.000Z',
          due_at: futureExpiry,
          claimed_by_agent_id: 'secret-agent-session-id-xyz',
          claimed_by_agent_name: 'WorkerA',
          claimed_at: '2026-11-23T05:00:00.000Z',
          heartbeat_at: '2026-11-23T05:01:00.000Z',
          claim_expires_at: futureExpiry,
          current_step: 'running tests',
          blocker: null,
          blocker_notoriety: 0,
          input_contract: { repo: 'string' },
          output_contract: { report: 'json' },
          required_tools: ['bash'],
          required_capabilities: [],
          acceptance_criteria: ['tests pass'],
          verification_plan: { command: 'npm test' },
          checkpoints: [{ parameter_id: 'cp-1', objective: 'Pass unit tests', status: 'passed' }],
        },
        {
          id: 't2',
          task_key: 'T-2',
          goal_id: 'g2',
          task_name: 'Expired Lease Task',
          task_type: 'verification',
          status: 'running',
          verification_status: 'not_started',
          priority: 2,
          claimed_by_agent_id: 'stale-agent-999',
          claimed_by_agent_name: 'WorkerB',
          claimed_at: '2026-11-23T04:00:00.000Z',
          claim_expires_at: pastExpiry,
          blocker_notoriety: 2,
          input_contract: {},
          output_contract: {},
          required_tools: [],
          required_capabilities: [],
          checkpoints: [],
        },
      ]);
    }
    if (url.includes('/rest/v1/socket_task_budgets?')) {
      return Response.json([{ task_id: 't1', max_total: 100000, input_used: 15000, output_used: 5000 }]);
    }
    return Response.json([]);
  }) as typeof fetch;

  const svc = createSubstrateService(makeEnv(), mockFetcher);
  const res = await svc.getVisionsGoalsGraph();

  // Never select secret claim or verification tokens; order tasks by started_at (not created_at)
  assert.equal(capturedTaskUrl.includes('claim_token'), false);
  assert.equal(capturedTaskUrl.includes('claimed_session_id'), false);
  assert.equal(capturedTaskUrl.includes('verification_claim_token'), false);
  assert.equal(capturedTaskUrl.includes('started_at.asc'), true);
  assert.equal(capturedTaskUrl.includes('created_at'), false);

  // Strict backend parity: only explicit backend visions, no derived fallback vision for unlinked g2
  assert.equal(res.visions.length, 1);
  assert.equal(res.visions.find((v) => v.id === 'v1')!.goalsCount, 1);
  assert.equal(res.goals.length, 2);
  const g1 = res.goals.find((g) => g.id === 'g1')!;
  const g2 = res.goals.find((g) => g.id === 'g2')!;
  assert.equal(g1.systemKey, 'ledger');
  assert.equal(g1.deadlineAt, futureExpiry);
  assert.equal(g2.visionId, null);

  const t1 = res.tasks.find((t) => t.id === 't1')!;
  assert.equal(t1.occupancy.leaseState, 'lease_valid');
  assert.equal(t1.dueAt, futureExpiry);
  assert.ok(t1.occupancy.agentDisplayLabel?.includes('WorkerA'));
  assert.equal(t1.occupancy.agentDisplayLabel?.includes('secret-agent-session-id-xyz'), false);
  assert.deepEqual(t1.contextLimit, { usedTokens: 20000, maxTokens: 100000, windowLabel: '100k tok' });
  assert.equal(t1.checkpoints.length, 1);

  const t2 = res.tasks.find((t) => t.id === 't2')!;
  assert.equal(t2.occupancy.leaseState, 'lease_expired');
  assert.equal(t2.contextLimit, null);

  // Activity propagation: g1 has valid agent task t1 -> agent_active -> v1 is agent_active
  assert.equal(t1.execution?.activityState, 'agent_active');
  assert.equal(g1.activityState, 'agent_active');
  assert.equal(res.visions.find((v) => v.id === 'v1')!.activityState, 'agent_active');
});

test('getTaskWorkspace returns canonical execution projection including task_events and isolated browser capability', async () => {
  const futureExpiry = new Date(Date.now() + 600_000).toISOString();
  const mockFetcher = (async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.includes('/rest/v1/tasks?')) {
      return Response.json([
        {
          id: 't-ws-1',
          task_key: 'T-WS-1',
          goal_id: null,
          task_name: 'Agent Browser Task',
          task_type: 'execution',
          status: 'running',
          verification_status: 'not_started',
          execution_actor_type: 'agent',
          claimed_by_agent_id: 'agent-ws',
          claimed_by_agent_name: 'AgentWS',
          claimed_at: '2026-11-30T11:00:00.000Z',
          heartbeat_at: '2026-11-30T11:05:00.000Z',
          claim_expires_at: futureExpiry,
          current_step: 'Browsing target page',
          required_tools: ['browser-automation'],
          required_capabilities: [],
          checkpoints: [],
        },
      ]);
    }
    if (url.includes('/rest/v1/task_events?')) {
      return Response.json([
        {
          id: 42,
          task_id: 't-ws-1',
          event_type: 'browser_action',
          agent_id: 'agent-ws',
          message: 'Navigated to target URL',
          payload: { capability_slug: 'browser-automation', session_id: 'pw-1' },
          occurred_at: '2026-11-30T11:04:00.000Z',
        },
      ]);
    }
    return Response.json([]);
  }) as typeof fetch;

  const svc = createSubstrateService(makeEnv(), mockFetcher);
  const ws = await svc.getTaskWorkspace('t-ws-1');
  assert.equal(ws.id, 't-ws-1');
  assert.equal(ws.execution?.activityState, 'agent_active');
  assert.equal(ws.execution?.activeCapabilitySlug, 'browser-automation');
  assert.equal(ws.execution?.executionLog.length, 1);
  assert.equal(ws.execution?.capabilities[0].sessionScope, 'agent_task');
});

test('getSkillsCatalog queries skills registry via Data API and falls back cleanly on RPC', async () => {
  const directFetch = (async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.includes('/rest/v1/skills?')) {
      return Response.json([
        {
          id: 10,
          name: 'Atomic Claim',
          slug: 'atomic-claim',
          description: 'Claims task sockets safely',
          status: 'active',
          metadata: { path: 'skills/atomic-claim/SKILL.md' },
          category_id: 'c1',
          current_version_id: 'v1',
        },
      ]);
    }
    if (url.includes('/rest/v1/skill_categories?')) {
      return Response.json([{ id: 'c1', name: 'Coordination' }]);
    }
    if (url.includes('/rest/v1/skill_versions?')) {
      return Response.json([{ id: 'v1', version: '2.0.0' }]);
    }
    if (url.includes('/rest/v1/skill_tool_links?')) {
      return Response.json([{ skill_id: 10, tool_id: 'tool1', is_required: true }]);
    }
    if (url.includes('/rest/v1/skill_tools?')) {
      return Response.json([{ id: 'tool1', slug: 'rpc', name: 'RPC', tool_type: 'mcp' }]);
    }
    return Response.json([]);
  }) as typeof fetch;

  const svc1 = createSubstrateService(makeEnv(), directFetch);
  const directRes = await svc1.getSkillsCatalog();
  assert.equal(directRes.skills.length, 1);
  assert.deepEqual(directRes.categories, ['Coordination']);
  assert.equal(directRes.skills[0].version, '2.0.0');
  assert.equal(directRes.skills[0].tools.length, 1);

  const rpcFetch = (async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.includes('/rest/v1/rpc/atax_mcp_skills_catalog_v1')) {
      return Response.json([{ id: 1, slug: 'fallback-skill', name: 'Fallback Skill', status: 'active' }]);
    }
    return new Response('permission denied', { status: 403 });
  }) as typeof fetch;

  const svc2 = createSubstrateService(makeEnv(), rpcFetch);
  const rpcRes = await svc2.getSkillsCatalog();
  assert.equal(rpcRes.skills.length, 1);
  assert.equal(rpcRes.skills[0].slug, 'fallback-skill');
});

test('getCapabilitiesCatalog falls back cleanly to skills when capabilities table returns HTTP 404', async () => {
  const mockFetcher = (async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.includes('/rest/v1/capabilities?')) {
      return new Response('Not Found', { status: 404 });
    }
    if (url.includes('/rest/v1/skills?')) {
      return Response.json([
        {
          id: 7,
          slug: 'cloudflare-deploy',
          name: 'Cloudflare Deploy',
          description: 'Deploy Workers via Cloudflare',
          status: 'active',
          current_version_id: null,
          metadata: {},
        },
      ]);
    }
    if (url.includes('/rest/v1/skill_')) {
      return Response.json([]);
    }
    return new Response('Not Found', { status: 404 });
  }) as typeof fetch;

  const svc = createSubstrateService(makeEnv(), mockFetcher);
  const res = await svc.getCapabilitiesCatalog();
  assert.equal(res.capabilities.length, 1);
  assert.equal(res.capabilities[0].slug, 'cloudflare-deploy');
  assert.equal(res.capabilities[0].isSkillBacked, true);
});

test('getWorkSockets falls back to base tasks columns when optional human-actor columns return HTTP 400', async () => {
  const futureExpiry = new Date(Date.now() + 600_000).toISOString();
  const mockFetcher = (async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.includes('/rest/v1/tasks?')) {
      if (url.includes('execution_actor_type') || url.includes('claimed_by_human_subject')) {
        return new Response(
          JSON.stringify({ code: '42703', message: 'column tasks.execution_actor_type does not exist' }),
          { status: 400, headers: { 'content-type': 'application/json' } }
        );
      }
      return Response.json([
        {
          id: 't-ws-fallback',
          task_key: 'T-WS-FB',
          goal_id: 'g1',
          parent_task_id: null,
          task_name: 'Fallback WorkSocket Task',
          description: 'Runs on schema without human-actor columns',
          status: 'running',
          verification_status: 'not_started',
          task_role: 'execution',
          execution_model: 'bounded-v2',
          loop_script_status: 'ready',
          claimed_by_agent_id: 'agent-1',
          claimed_by_agent_name: 'AgentOne',
          claimed_session_id: 'sess-1',
          claimed_at: '2026-11-30T10:00:00.000Z',
          heartbeat_at: '2026-11-30T10:05:00.000Z',
          claim_expires_at: futureExpiry,
          current_step: 'Executing',
          blocker: null,
          required_capabilities: ['supabase'],
          updated_at: '2026-11-30T10:05:00.000Z',
        },
      ]);
    }
    if (url.includes('/rest/v1/goals?')) {
      return Response.json([{ id: 'g1', goal_key: 'G-1', name: 'Goal One', system_id: 's1' }]);
    }
    if (url.includes('/rest/v1/systems?')) {
      return Response.json([{ id: 's1', system_key: 'atax' }]);
    }
    if (url.includes('/rest/v1/socket_task_authority?') || url.includes('/rest/v1/socket_context_cursors?') || url.includes('/rest/v1/agent_intelligence_profiles?')) {
      return new Response('Not Found', { status: 404 });
    }
    return Response.json([]);
  }) as typeof fetch;

  const svc = createSubstrateService(makeEnv(), mockFetcher);
  const res = await svc.getWorkSockets();
  assert.equal(res.tasks.length, 2);
  const taskSocket = res.tasks.find((item) => item.id === 't-ws-fallback');
  const goalSocket = res.tasks.find((item) => item.id === 'g1');
  assert.ok(taskSocket, 'expected fallback task WorkSocket');
  assert.ok(goalSocket, 'expected goal WorkSocket');
  assert.equal(taskSocket.socketType, 'task');
  assert.equal(taskSocket.executionActorType, 'agent');
  assert.equal(taskSocket.goalKey, 'G-1');
  assert.equal(taskSocket.systemKey, 'atax');
  assert.equal(goalSocket.socketType, 'goal');
  assert.equal(goalSocket.taskKey, 'G-1');
});

test('getWorkSockets surfaces Visions, Goals, plain queued Tasks, registered atax_work_sockets, and live agent instance leases', async () => {
  const futureExpiry = new Date(Date.now() + 600_000).toISOString();
  const mockFetcher = (async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.includes('/rest/v1/visions?')) {
      return Response.json([
        {
          id: 'v-1',
          vision_key: 'VIS-1',
          title: 'Autonomous Product Delivery',
          description: 'End-to-end product vision',
          target: 'product',
          status: 'active',
          metadata: {},
          created_at: '2026-12-01T00:00:00.000Z',
          updated_at: '2026-12-08T00:00:00.000Z',
        },
      ]);
    }
    if (url.includes('/rest/v1/vision_targets?')) {
      return Response.json([{ id: 'vt-1', vision_id: 'v-1', label: 'Primary' }]);
    }
    if (url.includes('/rest/v1/vision_target_goals?')) {
      return Response.json([{ vision_target_id: 'vt-1', goal_id: 'g-1' }]);
    }
    if (url.includes('/rest/v1/goals?')) {
      return Response.json([
        {
          id: 'g-1',
          goal_key: 'GOAL-1',
          name: 'Ship WorkSocket Sync',
          description: 'Ensure all valid WorkSockets appear',
          status: 'active',
          goal_type: 'delivery',
          system_id: 'sys-1',
          deadline_at: null,
          metadata: {},
          updated_at: '2026-12-08T01:00:00.000Z',
        },
      ]);
    }
    if (url.includes('/rest/v1/tasks?')) {
      return Response.json([
        {
          id: 't-plain-1',
          task_key: 'TASK-1',
          goal_id: 'g-1',
          parent_task_id: null,
          task_name: 'Plain Queued Task',
          description: 'No socket_task_budgets row and legacy execution_model',
          status: 'queued',
          verification_status: 'not_started',
          execution_actor_type: 'agent',
          task_role: 'execution',
          execution_model: 'legacy',
          loop_script_status: 'missing',
          claimed_by_agent_id: null,
          claimed_by_agent_name: null,
          claimed_by_human_subject: null,
          claimed_session_id: null,
          claimed_at: null,
          heartbeat_at: null,
          claim_expires_at: null,
          current_step: null,
          blocker: null,
          required_capabilities: [],
          due_at: null,
          updated_at: '2026-12-08T02:00:00.000Z',
        },
      ]);
    }
    if (url.includes('/rest/v1/systems?')) {
      return Response.json([{ id: 'sys-1', system_key: 'atax', name: 'ATAX' }]);
    }
    if (url.includes('/rest/v1/atax_work_sockets?')) {
      return Response.json([
        {
          socket_type: 'vision',
          socket_id: 'v-1',
          parent_socket_type: null,
          parent_socket_id: null,
          status: 'ready',
          deadline_at: null,
          intelligence_requirement: { domainTags: ['platform', 'ops'] },
          metadata: {},
          updated_at: '2026-12-08T02:10:00.000Z',
        },
        {
          socket_type: 'system',
          socket_id: 'sys-custom-1',
          parent_socket_type: null,
          parent_socket_id: null,
          status: 'ready',
          deadline_at: null,
          intelligence_requirement: { domains: ['infra'] },
          metadata: { title: 'Core Infra System' },
          updated_at: '2026-12-08T02:05:00.000Z',
        },
      ]);
    }
    if (url.includes('/rest/v1/work_nodes?')) {
      return Response.json([
        {
          id: 'wn-vis-1',
          node_key: 'wn-vision-key',
          level: 'vision',
          parent_id: null,
          system_key: 'atax',
          title: 'WorkNode Vision',
          description: 'Dual-modality WorkNode vision',
          status: 'in_progress',
          progress: 0.5,
          leaf_total: 2,
          leaf_completed: 1,
          is_leaf: false,
          socket_kind: 'decompose',
          claimed_by: null,
          claimed_at: null,
          claim_expires_at: null,
          metadata: {},
          updated_at: '2026-12-08T02:20:00.000Z',
        },
        {
          id: 'wn-task-1',
          node_key: 'wn-task-key',
          level: 'task',
          parent_id: 'wn-vis-1',
          system_key: 'atax',
          title: 'WorkNode Claimed Task',
          description: 'Active claimed work_node task',
          status: 'in_progress',
          progress: 0,
          leaf_total: 1,
          leaf_completed: 0,
          is_leaf: true,
          socket_kind: 'execute',
          claimed_by: 'agent-wn-1',
          claimed_at: '2026-12-08T02:00:00.000Z',
          claim_expires_at: futureExpiry,
          metadata: {},
          updated_at: '2026-12-08T02:25:00.000Z',
        },
      ]);
    }
    if (url.includes('/rest/v1/atax_agent_instances?')) {
      return Response.json([
        {
          agent_id: 'inst-1',
          provider_id: 'google',
          model_id: 'gemini-3.1-flash-lite',
          account_alias: 'primary',
          socket_type: 'goal',
          socket_id: 'g-1',
          status: 'running',
          intelligence_score: 79,
          attached_at: '2026-12-08T02:00:00.000Z',
          expires_at: futureExpiry,
          completed_at: null,
          updated_at: '2026-12-08T02:15:00.000Z',
        },
      ]);
    }
    return Response.json([]);
  }) as typeof fetch;

  const svc = createSubstrateService(makeEnv(), mockFetcher);
  const res = await svc.getWorkSockets();

  assert.equal(res.tasks.length, 6);
  const wnVision = res.tasks.find((s) => s.id === 'wn-vis-1');
  const wnTask = res.tasks.find((s) => s.id === 'wn-task-1');
  assert.ok(wnVision && wnVision.socketType === 'vision' && wnVision.childCount === 1);
  assert.ok(wnTask && wnTask.socketType === 'task' && wnTask.occupancy.leaseState === 'lease_valid' && wnTask.status === 'running');
  const vision = res.tasks.find((s) => s.id === 'v-1');
  const goal = res.tasks.find((s) => s.id === 'g-1');
  const task = res.tasks.find((s) => s.id === 't-plain-1');
  const system = res.tasks.find((s) => s.id === 'sys-custom-1');

  assert.ok(vision && vision.socketType === 'vision');
  assert.deepEqual(vision.domainTags, ['platform', 'ops']);
  assert.equal(vision.childCount, 1);

  assert.ok(goal && goal.socketType === 'goal');
  assert.equal(goal.status, 'running');
  assert.equal(goal.occupancy.leaseState, 'lease_valid');
  assert.equal(goal.visionId, 'v-1');
  assert.equal(goal.childCount, 1);

  assert.ok(task && task.socketType === 'task');
  assert.equal(task.status, 'queued');
  assert.equal(task.visionId, 'v-1');
  assert.equal(task.goalId, 'g-1');

  assert.ok(system && system.socketType === 'system');
  assert.equal(system.name, 'Core Infra System');
  assert.deepEqual(system.domainTags, ['infra']);

  assert.equal(res.workers.length, 1);
  assert.equal(res.workers[0].source, 'agent_instance');
  assert.equal(res.workers[0].enabled, true);
});

test('createSubstrateService rejects unconfigured env with Data API instructions', async () => {
  const svc = createSubstrateService({});
  await assert.rejects(
    () => svc.getSystemsGraph(),
    (err: unknown) =>
      err instanceof Error &&
      err.message.includes('ATAX_SUPABASE_URL') &&
      err.message.includes('ATAX_SUPABASE_SECRET_KEY')
  );
});

test('getAtaxDeployments and getActiveAtaxDeployments expose canonical deployment registry shape and active filtering', async () => {
  const nowIso = new Date().toISOString();
  const staleIso = new Date(Date.now() - 25_000 * 1000).toISOString();
  const mockFetcher = (async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.includes('/rest/v1/atax_workers?')) {
      return Response.json([
        {
          worker_id: 'dep-cf-1',
          app_url: 'https://atax.todadjp.workers.dev',
          status: 'active',
          registered_at: nowIso,
          last_heartbeat_at: nowIso,
          last_used_at: nowIso,
          active_invocations: 1,
          invocation_count: 12,
          metadata: { runtime: 'cloudflare-worker' },
        },
        {
          worker_id: 'dep-vercel-2',
          app_url: 'https://atax-preview.vercel.app',
          status: 'active',
          registered_at: staleIso,
          last_heartbeat_at: staleIso,
          last_used_at: null,
          active_invocations: 0,
          invocation_count: 3,
          metadata: { runtime: 'vercel' },
        },
      ]);
    }
    if (url.includes('/rest/v1/atax_work_triggers?')) {
      return Response.json([
        {
          trigger_id: 'trig-1',
          trigger_type: 'inference.execute',
          status: 'completed',
          priority: 5,
          target_worker_id: 'dep-cf-1',
          claimed_worker_id: 'dep-cf-1',
          work_socket_type: 'task',
          work_socket_id: 'task-1',
          attempt_count: 1,
          created_at: nowIso,
          completed_at: nowIso,
        },
      ]);
    }
    return Response.json([]);
  }) as typeof fetch;

  const svc = createSubstrateService(makeEnv(), mockFetcher);
  const all = await svc.getAtaxDeployments();
  assert.equal(all.deployments.length, 2);
  assert.equal(all.workers, undefined);
  assert.equal(all.deployments[0].deploymentId, 'dep-cf-1');
  assert.equal(all.deployments[0].status, 'active');
  assert.equal(all.deployments[0].eligible, true);
  assert.equal(all.deployments[1].deploymentId, 'dep-vercel-2');
  assert.equal(all.deployments[1].status, 'stale');
  assert.equal(all.deployments[1].eligible, false);
  assert.equal(all.recentTriggers[0].claimedDeploymentId, 'dep-cf-1');

  const activeOnly = await svc.getActiveAtaxDeployments();
  assert.equal(activeOnly.deployments.length, 1);
  assert.equal(activeOnly.deployments[0].deploymentId, 'dep-cf-1');

  const legacy = await svc.getActiveWorkers();
  assert.equal(legacy.deployments.length, 2);
  assert.equal(legacy.workers?.length, 2);
});

test('getLocalComputeEnvironments and isLocalComputeWorkerOnline preserve event-driven online status for Mac mini daemon', async () => {
  const nowMs = Date.parse('2026-12-10T10:34:24.000Z');
  const macMiniHeartbeat = '2026-12-10T08:56:01.511+00:00'; // ~5903s ago

  const defaultStaleCheck = isLocalComputeWorkerOnline(
    {
      status: 'idle',
      last_heartbeat_at: macMiniHeartbeat,
      metadata: { eventDriven: true },
    },
    nowMs
  );
  assert.equal(defaultStaleCheck.online, false);
  assert.ok((defaultStaleCheck.heartbeatAgeSeconds ?? 0) > 5000);

  const eventDrivenCheck = isLocalComputeWorkerOnline(
    {
      status: 'idle',
      last_heartbeat_at: macMiniHeartbeat,
      metadata: { eventDriven: true },
    },
    nowMs,
    null
  );
  assert.equal(eventDrivenCheck.online, true);
  assert.ok((eventDrivenCheck.heartbeatAgeSeconds ?? 0) > 5000);

  const explicitOffline = isLocalComputeWorkerOnline(
    {
      status: 'offline',
      last_heartbeat_at: new Date(nowMs - 5_000).toISOString(),
      metadata: { eventDriven: true },
    },
    nowMs
  );
  assert.equal(explicitOffline.online, false);

  const staleBounded = isLocalComputeWorkerOnline(
    {
      status: 'idle',
      last_heartbeat_at: macMiniHeartbeat,
      metadata: { eventDriven: true },
    },
    nowMs,
    90
  );
  assert.equal(staleBounded.online, false);

  const mockFetcher = (async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.includes('/rest/v1/atax_local_workers?')) {
      return Response.json([
        {
          worker_id: 'Monking-MacMini-1-darwin-x64',
          hostname: 'Monking-MacMini-1.local',
          platform: 'darwin',
          arch: 'x64',
          os_release: '21.6.0',
          cpus: 4,
          status: 'idle',
          current_job_id: null,
          capabilities: ['git', 'node'],
          metadata: { eventDriven: true, nodeVersion: 'v20.20.2' },
          connected_at: macMiniHeartbeat,
          last_heartbeat_at: macMiniHeartbeat,
          updated_at: macMiniHeartbeat,
        },
        {
          worker_id: 'offline-box',
          hostname: 'offline.local',
          platform: 'linux',
          arch: 'x64',
          status: 'offline',
          current_job_id: null,
          capabilities: ['git'],
          metadata: { eventDriven: true },
          connected_at: macMiniHeartbeat,
          last_heartbeat_at: macMiniHeartbeat,
          updated_at: macMiniHeartbeat,
        },
      ]);
    }
    return Response.json([]);
  }) as typeof fetch;

  const svc = createSubstrateService(makeEnv(), mockFetcher);
  const strictRes = await svc.getLocalComputeEnvironments();
  assert.equal(strictRes.providerId, 'local_daemon');
  assert.equal(strictRes.backend, 'supabase');
  assert.equal(strictRes.count, 2);
  assert.equal(strictRes.onlineCount, 0);
  assert.equal(strictRes.workers[0].online, false);

  const res = await svc.getLocalComputeEnvironments({ staleAfterSeconds: null });
  assert.equal(res.providerId, 'local_daemon');
  assert.equal(res.backend, 'supabase');
  assert.equal(res.count, 2);
  assert.equal(res.onlineCount, 1);
  assert.equal(res.workers[0].worker_id, 'Monking-MacMini-1-darwin-x64');
  assert.equal(res.workers[0].online, true);
  assert.equal(res.workers[1].worker_id, 'offline-box');
  assert.equal(res.workers[1].online, false);
});

test('getAtaxDeployments computes fleetBalance fairness telemetry and per-deployment balancing metrics', async () => {
  const nowIso = new Date().toISOString();
  const mockFetcher = (async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.includes('/rest/v1/atax_workers?')) {
      return Response.json([
        {
          worker_id: 'dep-a',
          app_url: 'https://a.atax.workers.dev',
          status: 'active',
          registered_at: nowIso,
          last_heartbeat_at: nowIso,
          last_used_at: nowIso,
          active_invocations: 1,
          invocation_count: 10,
          max_concurrency: 2,
          dispatch_weight: 1,
          usage_window_started_at: nowIso,
          usage_window_invocations: 4,
          usage_window_units: 4,
          last_assignment_at: nowIso,
          metadata: { runtime: 'cloudflare-worker', region: 'bom', capabilities: ['work-trigger', 'mcp'], last_duration_ms: 320 },
        },
        {
          worker_id: 'dep-b',
          app_url: 'https://b.atax.workers.dev',
          status: 'active',
          registered_at: nowIso,
          last_heartbeat_at: nowIso,
          last_used_at: nowIso,
          active_invocations: 2,
          invocation_count: 20,
          max_concurrency: 4,
          dispatch_weight: 2,
          usage_window_started_at: nowIso,
          usage_window_invocations: 16,
          usage_window_units: 16,
          last_assignment_at: nowIso,
          metadata: { runtime: 'cloudflare-worker', region: 'fra', capabilities: ['work-trigger', 'workers-ai'], last_duration_ms: 540 },
        },
      ]);
    }
    return Response.json([]);
  }) as typeof fetch;

  const svc = createSubstrateService(makeEnv(), mockFetcher);
  const res = await svc.getAtaxDeployments();
  assert.ok(res.fleetBalance);
  assert.equal(res.fleetBalance.status, 'balanced');
  assert.equal(res.fleetBalance.eligibleCount, 2);
  assert.equal(res.fleetBalance.totalMaxConcurrency, 6);
  assert.equal(res.fleetBalance.totalActiveInvocations, 3);
  assert.equal(res.fleetBalance.totalWindowInvocations, 20);
  assert.equal(res.fleetBalance.jainFairnessIndex, 1);
  assert.equal(res.fleetBalance.imbalanceRatio, 1);

  assert.equal(res.deployments[0].maxConcurrency, 2);
  assert.equal(res.deployments[0].dispatchWeight, 1);
  assert.equal(res.deployments[0].region, 'bom');
  assert.equal(res.deployments[0].lastDurationMs, 320);
  assert.equal(res.deployments[0].capacityShare, 0.2);
  assert.equal(res.deployments[0].observedShare, 0.2);

  assert.equal(res.deployments[1].capacityShare, 0.8);
  assert.equal(res.deployments[1].observedShare, 0.8);
});
