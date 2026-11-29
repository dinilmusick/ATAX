import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createHumanTaskWorkspaceService,
  dispatchHumanTaskRequest,
} from './humanTaskWorkspace.ts';

function makeEnv() {
  return {
    ATAX_SUPABASE_URL: 'https://vcaerawuwffziufvpbvw.supabase.co',
    ATAX_SUPABASE_SECRET_KEY: 'sb_secret_mock_key_1234567890abcdef',
  };
}

const SESSION_TOKEN = 'a'.repeat(64);
const HUMAN_TASK_ID = '11111111-1111-4111-8111-111111111111';
const AGENT_TASK_ID = '22222222-2222-4222-8222-222222222222';
const CLAIM_TOKEN = '33333333-3333-4333-8333-333333333333';

function humanTaskRow(overrides: Record<string, unknown> = {}) {
  return {
    id: HUMAN_TASK_ID,
    task_key: 'HUMAN-1',
    goal_id: '44444444-4444-4444-8444-444444444444',
    task_name: 'Review evidence',
    description: 'Manually review the submitted evidence.',
    status: 'queued',
    execution_actor_type: 'human',
    human_workspace: {
      instructions: 'Review the evidence and write the verdict',
      context: 'Extra fixture context',
      resources: [
        { label: 'Evidence board', url: 'https://example.test/evidence', description: 'Primary source' },
        { label: 'Bad scheme', url: 'javascript:alert(1)' },
        { label: 'Broken', url: 'not a url' },
      ],
      result: { prompt: 'Final verdict', placeholder: 'Write your verdict', required: true },
    },
    claimed_by_human_subject: null,
    human_claimed_at: null,
    claimed_at: null,
    claim_expires_at: null,
    input_contract: { evidence_url: 'string' },
    output_contract: { verdict: 'string' },
    checkpoints: [{ parameter_id: 'cp1', objective: 'Verdict recorded', status: 'pending' }],
    result_summary: null,
    result_submitted_at: null,
    completed_at: null,
    ...overrides,
  };
}

interface RpcExpectation {
  name: string;
  status?: number;
  body?: Record<string, unknown>;
  response?: unknown;
}

function makeFetch(options: {
  tasksRows?: Array<Record<string, unknown>>;
  rpc?: RpcExpectation[];
}) {
  const calls: Array<{ method: string; url: string; body: unknown; headers: Record<string, string> }> = [];
  const fetcher = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = (init?.method || 'GET').toUpperCase();
    const headers = (init?.headers || {}) as Record<string, string>;
    const body = typeof init?.body === 'string' ? JSON.parse(init.body) : null;
    calls.push({ method, url, body, headers });

    const rpcMatch = url.match(/\/rest\/v1\/rpc\/([\w.]+)/);
    if (rpcMatch) {
      const name = rpcMatch[1];
      const expected = options.rpc?.find((r) => r.name === name);
      if (!expected) {
        return Response.json(
          { message: `unexpected rpc ${name}`, code: 'P0001' },
          { status: 400 }
        );
      }
      if (expected.body) {
        assert.deepEqual(body, expected.body);
      }
      if (expected.status && expected.status !== 200) {
        return Response.json(
          { message: expected.body?.message ?? 'Human task is unavailable or claimed by another human', code: 'P0001' },
          { status: expected.status }
        );
      }
      return Response.json(expected.response ?? null);
    }

    if (url.includes('/rest/v1/tasks?')) {
      return Response.json(options.tasksRows ?? []);
    }

    return Response.json({ message: 'not found' }, { status: 404 });
  }) as typeof fetch;
  return { fetcher, calls };
}

function requestWithSession(
  url: string,
  init: { method?: string; body?: unknown; origin?: string; withCookie?: boolean } = {}
): Request {
  const headers: Record<string, string> = {};
  if (init.withCookie !== false) {
    headers.cookie = `atax_settings_session=${SESSION_TOKEN}`;
  }
  if (init.origin) headers.origin = init.origin;
  return new Request(url, {
    method: init.method || 'GET',
    headers,
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
  });
}

test('human workspace requires an authenticated session', async () => {
  const { fetcher } = makeFetch({ tasksRows: [] });
  const service = createHumanTaskWorkspaceService(makeEnv(), fetcher);
  const result = await dispatchHumanTaskRequest(
    requestWithSession(`http://localhost/api/substrate/human-tasks/${HUMAN_TASK_ID}/workspace`, {
      withCookie: false,
    }),
    service
  );
  assert.equal(result?.status, 401);
  assert.match(String((result?.body as { error: string }).error), /Authenticated human session/);
});

test('workspace read rejects agent-execution tasks', async () => {
  const { fetcher } = makeFetch({
    tasksRows: [humanTaskRow({ id: AGENT_TASK_ID, execution_actor_type: 'agent' })],
    rpc: [
      { name: 'atax_mcp_validate_instance_session_v1', response: true },
      { name: 'atax_mcp_instance_owner_subject_v1', response: 'owner-human' },
    ],
  });
  const service = createHumanTaskWorkspaceService(makeEnv(), fetcher);
  const result = await dispatchHumanTaskRequest(
    requestWithSession(`http://localhost/api/substrate/human-tasks/${AGENT_TASK_ID}/workspace`),
    service
  );
  assert.equal(result?.status, 409);
  assert.match(String((result?.body as { error: string }).error), /agents/);
});

test('workspace read returns normalized task-scoped configuration to the session owner', async () => {
  const { fetcher } = makeFetch({
    tasksRows: [humanTaskRow()],
    rpc: [
      { name: 'atax_mcp_validate_instance_session_v1', response: true },
      { name: 'atax_mcp_instance_owner_subject_v1', response: 'owner-human' },
    ],
  });
  const service = createHumanTaskWorkspaceService(makeEnv(), fetcher);
  const result = await dispatchHumanTaskRequest(
    requestWithSession(`http://localhost/api/substrate/human-tasks/${HUMAN_TASK_ID}/workspace`),
    service
  );
  assert.equal(result?.status, 200);
  const body = result?.body as {
    task: { id: string; title: string; inputs: string[]; checkpoints: unknown[] };
    workspace: {
      instructions: string;
      resources: Array<{ label: string; url: string }>;
      resultPrompt: string;
      resultRequired: boolean;
    };
    claim: { claimed: boolean; mine: boolean };
    result: unknown;
  };
  assert.equal(body.task.id, HUMAN_TASK_ID);
  assert.equal(body.task.title, 'Review evidence');
  assert.deepEqual(body.task.inputs, ['evidence_url']);
  assert.equal(body.task.checkpoints.length, 1);
  assert.equal(body.workspace.instructions, 'Review the evidence and write the verdict');
  assert.equal(body.workspace.resources.length, 1);
  assert.equal(body.workspace.resources[0].url, 'https://example.test/evidence');
  assert.equal(body.workspace.resultPrompt, 'Final verdict');
  assert.equal(body.workspace.resultRequired, true);
  assert.equal(body.claim.claimed, false);
  assert.equal(body.claim.mine, false);
  assert.equal(body.result, null);
});

test('claim derives the human subject from the validated session, not client input', async () => {
  const { fetcher, calls } = makeFetch({
    rpc: [
      {
        name: 'atax_mcp_validate_instance_session_v1',
        response: true,
      },
      {
        name: 'atax_mcp_instance_owner_subject_v1',
        response: 'owner-human',
      },
      {
        name: 'task_ledger_claim_human',
        body: {
          task_id_in: HUMAN_TASK_ID,
          human_subject_in: 'owner-human',
        },
        response: humanTaskRow({
          status: 'running',
          claimed_by_human_subject: 'owner-human',
          claim_expires_at: '2026-11-30T12:00:00Z',
          claim_token: CLAIM_TOKEN,
        }),
      },
    ],
  });
  const service = createHumanTaskWorkspaceService(makeEnv(), fetcher);
  const result = await dispatchHumanTaskRequest(
    requestWithSession(`http://localhost/api/substrate/human-tasks/${HUMAN_TASK_ID}/claim`, {
      method: 'POST',
      body: { subject: 'attacker-supplied-subject' },
    }),
    service
  );
  assert.equal(result?.status, 403);
  assert.match(String((result?.body as { error: string }).error), /does not match/);
  assert.equal(
    calls.some((c) => c.url.includes('task_ledger_claim_human')),
    false,
    'claim RPC must not run when the supplied identity is invalid'
  );

  const ok = await dispatchHumanTaskRequest(
    requestWithSession(`http://localhost/api/substrate/human-tasks/${HUMAN_TASK_ID}/claim`, {
      method: 'POST',
      body: { subject: 'owner-human' },
    }),
    service
  );
  assert.equal(ok?.status, 200);
  const claimBody = ok?.body as { claimToken: string; subject: string };
  assert.equal(claimBody.claimToken, CLAIM_TOKEN);
  assert.equal(claimBody.subject, 'owner-human');
  const claimCall = calls.find((c) => c.url.includes('task_ledger_claim_human'));
  assert.equal((claimCall?.body as Record<string, unknown>).human_subject_in, 'owner-human');
});

test('claim rejects an unauthenticated caller and cross-origin mutations', async () => {
  const { fetcher } = makeFetch({});
  const service = createHumanTaskWorkspaceService(makeEnv(), fetcher);

  const unauth = await dispatchHumanTaskRequest(
    requestWithSession(`http://localhost/api/substrate/human-tasks/${HUMAN_TASK_ID}/claim`, {
      method: 'POST',
      body: {},
      withCookie: false,
    }),
    service
  );
  assert.equal(unauth?.status, 401);

  const crossOrigin = await dispatchHumanTaskRequest(
    requestWithSession(`http://localhost/api/substrate/human-tasks/${HUMAN_TASK_ID}/claim`, {
      method: 'POST',
      body: {},
      origin: 'https://evil.example',
    }),
    service
  );
  assert.equal(crossOrigin?.status, 403);
});

test('claim surfaces ledger lease-ownership rejection', async () => {
  const { fetcher } = makeFetch({
    rpc: [
      { name: 'atax_mcp_validate_instance_session_v1', response: true },
      { name: 'atax_mcp_instance_owner_subject_v1', response: 'owner-human' },
      {
        name: 'task_ledger_claim_human',
        status: 400,
        response: null,
      },
    ],
  });
  const service = createHumanTaskWorkspaceService(makeEnv(), fetcher);
  const result = await dispatchHumanTaskRequest(
    requestWithSession(`http://localhost/api/substrate/human-tasks/${HUMAN_TASK_ID}/claim`, {
      method: 'POST',
      body: {},
    }),
    service
  );
  assert.equal(result?.status, 400);
  assert.match(String((result?.body as { error: string }).error), /claimed by another human/);
});

test('submit requires a valid claim token before touching the ledger', async () => {
  const { fetcher, calls } = makeFetch({
    rpc: [
      { name: 'atax_mcp_validate_instance_session_v1', response: true },
      { name: 'atax_mcp_instance_owner_subject_v1', response: 'owner-human' },
    ],
  });
  const service = createHumanTaskWorkspaceService(makeEnv(), fetcher);
  const result = await dispatchHumanTaskRequest(
    requestWithSession(`http://localhost/api/substrate/human-tasks/${HUMAN_TASK_ID}/submit`, {
      method: 'POST',
      body: { claimToken: 'not-a-uuid', result: { content: 'x' } },
    }),
    service
  );
  assert.equal(result?.status, 403);
  assert.equal(calls.some((c) => c.url.includes('task_ledger_submit_human_result')), false);
});

test('submit persists the human result through the canonical ledger RPC', async () => {
  const { fetcher, calls } = makeFetch({
    rpc: [
      { name: 'atax_mcp_validate_instance_session_v1', response: true },
      { name: 'atax_mcp_instance_owner_subject_v1', response: 'owner-human' },
      {
        name: 'task_ledger_submit_human_result',
        body: {
          task_id_in: HUMAN_TASK_ID,
          human_subject_in: 'owner-human',
          claim_token_in: CLAIM_TOKEN,
          result_in: { content: 'Verdict: approved' },
          result_summary_in: 'Manual review completed',
        },
        response: humanTaskRow({
          status: 'completed',
          verification_status: 'not_required',
          claimed_by_human_subject: 'owner-human',
          claim_token: CLAIM_TOKEN,
          result_summary: 'Manual review completed',
          result_submitted_at: '2026-11-30T12:00:00Z',
          completed_at: '2026-11-30T12:00:00Z',
        }),
      },
    ],
  });
  const service = createHumanTaskWorkspaceService(makeEnv(), fetcher);
  const result = await dispatchHumanTaskRequest(
    requestWithSession(`http://localhost/api/substrate/human-tasks/${HUMAN_TASK_ID}/submit`, {
      method: 'POST',
      body: {
        claimToken: CLAIM_TOKEN,
        result: { content: 'Verdict: approved' },
        summary: 'Manual review completed',
      },
    }),
    service
  );
  assert.equal(result?.status, 200);
  const body = result?.body as {
    id: string;
    status: string;
    verificationStatus: string;
    resultSummary: string | null;
  };
  assert.equal(body.id, HUMAN_TASK_ID);
  assert.equal(body.status, 'completed');
  assert.equal(body.verificationStatus, 'not_required');
  assert.equal(body.resultSummary, 'Manual review completed');
  const rpcBody = calls.find((c) => c.url.includes('task_ledger_submit_human_result'))
    ?.body as Record<string, unknown>;
  assert.equal(rpcBody?.claim_token_in, CLAIM_TOKEN);
  assert.deepEqual(rpcBody?.result_in, { content: 'Verdict: approved' });
});

test('submit rejects non-object results and requires ownership', async () => {
  const { fetcher } = makeFetch({
    rpc: [
      { name: 'atax_mcp_validate_instance_session_v1', response: true },
      { name: 'atax_mcp_instance_owner_subject_v1', response: 'owner-human' },
      {
        name: 'task_ledger_submit_human_result',
        status: 400,
        response: null,
      },
    ],
  });
  const service = createHumanTaskWorkspaceService(makeEnv(), fetcher);

  const badResult = await dispatchHumanTaskRequest(
    requestWithSession(`http://localhost/api/substrate/human-tasks/${HUMAN_TASK_ID}/submit`, {
      method: 'POST',
      body: { claimToken: CLAIM_TOKEN, result: 'a string is not a result object' },
    }),
    service
  );
  assert.equal(badResult?.status, 400);

  const ownership = await dispatchHumanTaskRequest(
    requestWithSession(`http://localhost/api/substrate/human-tasks/${HUMAN_TASK_ID}/submit`, {
      method: 'POST',
      body: { claimToken: CLAIM_TOKEN, result: { content: 'x' } },
    }),
    service
  );
  assert.equal(ownership?.status, 400);
});

test('release clears the owned claim through the canonical ledger RPC', async () => {
  const { fetcher, calls } = makeFetch({
    rpc: [
      { name: 'atax_mcp_validate_instance_session_v1', response: true },
      { name: 'atax_mcp_instance_owner_subject_v1', response: 'owner-human' },
      {
        name: 'task_ledger_release_human',
        body: {
          task_id_in: HUMAN_TASK_ID,
          human_subject_in: 'owner-human',
          claim_token_in: CLAIM_TOKEN,
        },
        response: humanTaskRow({ status: 'queued' }),
      },
    ],
  });
  const service = createHumanTaskWorkspaceService(makeEnv(), fetcher);
  const result = await dispatchHumanTaskRequest(
    requestWithSession(`http://localhost/api/substrate/human-tasks/${HUMAN_TASK_ID}/release`, {
      method: 'POST',
      body: { claimToken: CLAIM_TOKEN },
    }),
    service
  );
  assert.equal(result?.status, 200);
  assert.deepEqual(result?.body, { ok: true });
  assert.ok(calls.some((c) => c.url.includes('task_ledger_release_human')));
});

test('workspace read is same-origin safe and unknown paths are not dispatched', async () => {
  const { fetcher, calls } = makeFetch({ tasksRows: [humanTaskRow()] });
  const service = createHumanTaskWorkspaceService(makeEnv(), fetcher);

  const unknownAction = await dispatchHumanTaskRequest(
    requestWithSession(`http://localhost/api/substrate/human-tasks/${HUMAN_TASK_ID}/execute`),
    service
  );
  assert.equal(unknownAction, null);

  const badUuid = await dispatchHumanTaskRequest(
    requestWithSession(`http://localhost/api/substrate/human-tasks/not-a-uuid/workspace`),
    service
  );
  assert.equal(badUuid, null);

  const wrongMethod = await dispatchHumanTaskRequest(
    requestWithSession(`http://localhost/api/substrate/human-tasks/${HUMAN_TASK_ID}/claim`, {
      method: 'GET',
    }),
    service
  );
  assert.equal(wrongMethod?.status, 405);
  assert.equal(calls.some((c) => c.url.includes('task_ledger_claim_human')), false);
});
