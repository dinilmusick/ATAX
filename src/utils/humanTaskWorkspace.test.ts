import test from 'node:test';
import assert from 'node:assert/strict';
import {
  claimStorageKey,
  clearStoredClaimToken,
  claimHumanTask,
  fetchHumanTaskWorkspace,
  isHumanTask,
  loadStoredClaimToken,
  releaseHumanTaskClaim,
  storeClaimToken,
  submitHumanTaskResult,
  validateFinalResult,
} from './humanTaskWorkspace.ts';

test('human tasks are identified by their execution actor type', () => {
  assert.equal(isHumanTask({ executionActorType: 'human' }), true);
  assert.equal(isHumanTask({ executionActorType: 'agent' }), false);
  assert.equal(isHumanTask({}), false);
  assert.equal(isHumanTask(null), false);
});

test('final result validation enforces required non-empty content', () => {
  assert.equal(
    validateFinalResult('', true),
    'A final result is required before completing this task.'
  );
  assert.equal(validateFinalResult('   ', true), 'A final result is required before completing this task.');
  assert.equal(validateFinalResult('', false), null);
  assert.equal(validateFinalResult('Verdict: approved', true), null);
  assert.equal(
    validateFinalResult('x'.repeat(100001), true),
    'The final result exceeds the maximum length of 100000 characters.'
  );
});

test('claim tokens are stored scoped to the task and survive unsafe storage', () => {
  assert.equal(claimStorageKey('task-1'), 'atax_human_task_claim:task-1');

  assert.equal(loadStoredClaimToken('task-1'), null);
  assert.doesNotThrow(() => storeClaimToken('task-1', 'token'));
  assert.doesNotThrow(() => clearStoredClaimToken('task-1'));
});

function jsonResponse(body: unknown, status = 200) {
  return (async () =>
    new Response(JSON.stringify(body), {
      status,
      headers: { 'Content-Type': 'application/json' },
    }))() as unknown as Response;
}

test('workspace fetch surfaces ledger errors and returns the view', async () => {
  const calls: Array<{ url: string; init?: RequestInit }> = [];
  const fetcher = (async (input: RequestInfo | URL, init?: RequestInit) => {
    calls.push({ url: String(input), init });
    if (calls.length === 1) {
      return jsonResponse({ error: 'Authenticated human session is required.' }, 401);
    }
    return jsonResponse({
      task: { id: 't1', taskKey: 'HUMAN-1', title: 'Review' },
      workspace: { instructions: 'Do the review', resources: [], resultPrompt: 'Verdict', resultRequired: true },
      claim: { claimed: false, mine: false, subject: null, claimedAt: null, leaseExpiresAt: null, leaseExpired: false },
      result: null,
    });
  }) as typeof fetch;

  await assert.rejects(
    () => fetchHumanTaskWorkspace('t1', fetcher),
    /Authenticated human session is required/
  );

  const view = await fetchHumanTaskWorkspace('t1', fetcher);
  assert.equal(view.task.taskKey, 'HUMAN-1');
  assert.equal(view.workspace.resultRequired, true);
  assert.equal(calls[1].url, '/api/substrate/human-tasks/t1/workspace');
});

test('claim posts to the task-scoped endpoint and returns the fencing token', async () => {
  const calls: Array<{ url: string; init?: RequestInit }> = [];
  const fetcher = (async (input: RequestInfo | URL, init?: RequestInit) => {
    calls.push({ url: String(input), init });
    if (calls.length === 1) {
      return jsonResponse({ error: 'Human task is unavailable or claimed by another human' }, 400);
    }
    return jsonResponse({ claimToken: '33333333-3333-4333-8333-333333333333', subject: 'owner', leaseExpiresAt: null });
  }) as typeof fetch;

  await assert.rejects(
    () => claimHumanTask('t1', {}, fetcher),
    /claimed by another human/
  );

  const claim = await claimHumanTask('t1', { leaseSeconds: 3600 }, fetcher);
  assert.equal(claim.claimToken, '33333333-3333-4333-8333-333333333333');
  assert.equal(calls[1].url, '/api/substrate/human-tasks/t1/claim');
  assert.equal(calls[1].init?.method, 'POST');
  assert.deepEqual(JSON.parse(String(calls[1].init?.body)), { leaseSeconds: 3600 });
});

test('submission posts claim token, result and summary', async () => {
  const calls: Array<{ url: string; init?: RequestInit }> = [];
  const fetcher = (async (input: RequestInfo | URL, init?: RequestInit) => {
    calls.push({ url: String(input), init });
    if (calls.length === 1) {
      return jsonResponse({ error: 'Human task claim not found, expired, or not owned by agent' }, 400);
    }
    return jsonResponse({
      id: 't1',
      taskKey: 'HUMAN-1',
      status: 'completed',
      verificationStatus: 'not_required',
      resultSummary: 'Done',
      resultSubmittedAt: '2026-11-30T12:00:00Z',
      completedAt: '2026-11-30T12:00:00Z',
    });
  }) as typeof fetch;

  await assert.rejects(
    () =>
      submitHumanTaskResult(
        't1',
        { claimToken: 'bad-token', result: { content: 'x' } },
        fetcher
      ),
    /not found, expired, or not owned/
  );

  const submitted = await submitHumanTaskResult(
    't1',
    { claimToken: '33333333-3333-4333-8333-333333333333', result: { content: 'Verdict' }, summary: 'Done' },
    fetcher
  );
  assert.equal(submitted.status, 'completed');
  assert.equal(submitted.verificationStatus, 'not_required');
  assert.equal(calls[1].url, '/api/substrate/human-tasks/t1/submit');
  assert.deepEqual(JSON.parse(String(calls[1].init?.body)), {
    claimToken: '33333333-3333-4333-8333-333333333333',
    result: { content: 'Verdict' },
    summary: 'Done',
  });
});

test('release posts the claim token to the task-scoped endpoint', async () => {
  const calls: Array<{ url: string; init?: RequestInit }> = [];
  const fetcher = (async (input: RequestInfo | URL, init?: RequestInit) => {
    calls.push({ url: String(input), init });
    if (calls.length === 1) {
      return jsonResponse({ error: 'Human task claim not found, expired, or not owned by agent' }, 400);
    }
    return jsonResponse({ ok: true });
  }) as typeof fetch;

  await assert.rejects(
    () => releaseHumanTaskClaim('t1', 'bad-token', fetcher),
    /not found, expired, or not owned/
  );

  await releaseHumanTaskClaim('t1', '33333333-3333-4333-8333-333333333333', fetcher);
  assert.equal(calls[1].url, '/api/substrate/human-tasks/t1/release');
  assert.deepEqual(JSON.parse(String(calls[1].init?.body)), {
    claimToken: '33333333-3333-4333-8333-333333333333',
  });
});
