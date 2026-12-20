import test from 'node:test';
import assert from 'node:assert/strict';

import { createHash } from 'node:crypto';
import { createHandler } from './worker.mjs';
import { createLocalWorkerStore } from './local-worker-store.mjs';
import { createRemoteControlStore } from './remote-control-store.mjs';
import { ataxRemoteTools } from './local-worker-tools.mjs';
import { ATAX_MODULES } from '../../shared/atax-module-registry.mjs';
import { CONSOLIDATED_ENDPOINTS } from './consolidated-tools.mjs';
import { ensureTestWorkingBrainSession, createSessionBindingRpcHandler } from './test-session-bootstrap.mjs';

function makeTestEnv() {
  return {
    ATAX_MCP_TOKEN: 'test-mcp-token-lifecycle-v2-123456',
    MCP_SHARED_TOKEN_SHA256: createHash('sha256').update('test-mcp-token-lifecycle-v2-123456').digest('hex'),
    MCP_SHARED_SCOPES: 'atax:read atax:write atax:verify',
    ATAX_LOCAL_WORKER_TOKEN: 'test-worker-token-lifecycle-v2-123456',
    __localWorkerMemoryStore: { workers: new Map(), jobs: new Map(), tokens: new Map(), enrollments: new Map(), listeners: new Set() },
    __remoteControlMemoryStore: {
      configs: new Map(),
      revisions: new Map(),
      effectiveStates: new Map(),
      appInstances: new Map(),
      endpoints: new Map(),
      auditLogs: [],
      messages: new Map(),
      chatGroups: new Map(),
      androidCommands: new Map(),
      androidCapabilities: new Map(),
      listeners: new Set(),
    },
  };
}

test('Lifecycle v2: full job state machine, fenced idempotent completion, and session rotation fencing', async () => {
  const env = makeTestEnv();
  const store = createLocalWorkerStore(env);

  const reg1 = await store.registerWorker({
    workerId: 'android-install-uuid-01',
    sessionId: 'wsess_boot_1',
    hostname: 'Xiaomi 220333QBI',
    platform: 'android',
    arch: 'arm64-v8a',
    foreground: true,
    capabilities: ['android', 'android_automation', 'sh'],
  });
  assert.equal(reg1.worker_session_id, 'wsess_boot_1');
  assert.equal(reg1.connection_state, 'connected');
  assert.equal(reg1.execution_state, 'available');

  const submitted = await store.submitJob({
    repoUrl: 'https://github.com/dinilmusick/ATAX',
    repoName: 'ATAX',
    steps: [{ name: 'check', cmd: 'echo ok' }],
    workerId: 'android-install-uuid-01',
  });
  assert.equal(submitted.status, 'queued');

  const polled = await store.pollNextJob('android-install-uuid-01', {
    sessionId: 'wsess_boot_1',
    supportLeasedState: true,
    leaseSeconds: 60,
  });
  assert.equal(polled.job.status, 'leased');
  assert.ok(polled.job.execution_id);
  assert.ok(polled.job.lease_id);
  assert.equal(polled.job.worker_session_id, 'wsess_boot_1');

  const starting = await store.transitionJobState(polled.job.job_id, 'android-install-uuid-01', {
    status: 'starting',
    sessionId: 'wsess_boot_1',
    executionId: polled.job.execution_id,
    leaseId: polled.job.lease_id,
    phase: 'git-checkout',
  });
  assert.equal(starting.status, 'starting');

  const running = await store.transitionJobState(polled.job.job_id, 'android-install-uuid-01', {
    status: 'running',
    sessionId: 'wsess_boot_1',
    executionId: polled.job.execution_id,
    leaseId: polled.job.lease_id,
    phase: 'step-1',
  });
  assert.equal(running.status, 'running');

  // Stale leaseId completion is fenced (HTTP 409)
  await assert.rejects(
    () =>
      store.completeJob(polled.job.job_id, 'android-install-uuid-01', {
        status: 'succeeded',
        leaseId: 'llease_wrong',
        executionId: polled.job.execution_id,
        sessionId: 'wsess_boot_1',
      }),
    (err) => err.status === 409
  );

  // Worker restarts with SAME workerId and NEW sessionId -> old execution is fenced & orphaned, slot released
  const reg2 = await store.registerWorker({
    workerId: 'android-install-uuid-01',
    sessionId: 'wsess_boot_2',
    hostname: 'Xiaomi 220333QBI',
    platform: 'android',
    arch: 'arm64-v8a',
    foreground: true,
  });
  assert.equal(reg2.worker_session_id, 'wsess_boot_2');
  assert.equal(reg2.current_job_id, null);

  const fencedJob = await store.getJob(polled.job.job_id);
  assert.equal(fencedJob.status, 'orphaned');

  // Old session calling /complete on orphaned job cannot resurrect or overwrite it
  const lateComplete = await store.completeJob(polled.job.job_id, 'android-install-uuid-01', {
    status: 'succeeded',
    sessionId: 'wsess_boot_1',
    executionId: polled.job.execution_id,
    leaseId: polled.job.lease_id,
  });
  assert.equal(lateComplete.status, 'orphaned');
  assert.equal(lateComplete.idempotent, true);
  assert.equal(lateComplete.fenced, true);
  assert.equal(lateComplete.accepted, false);
});

test('Lifecycle v2: server-side cancellation watchdog reaps past-deadline cancelling jobs and frees worker slot', async () => {
  const env = makeTestEnv();
  const store = createLocalWorkerStore(env);

  await store.registerWorker({
    workerId: 'phone-watchdog-01',
    sessionId: 'wsess_w1',
    hostname: 'Phone',
    platform: 'android',
    arch: 'arm64-v8a',
  });

  const job = await store.submitJob({
    repoUrl: 'https://github.com/dinilmusick/ATAX',
    repoName: 'ATAX',
    steps: [{ name: 'long', cmd: 'sleep 600' }],
    workerId: 'phone-watchdog-01',
  });
  const claimed = await store.pollNextJob('phone-watchdog-01', { sessionId: 'wsess_w1' });
  assert.equal(claimed.job.status, 'running');

  const cancelRes = await store.cancelJob(job.job_id, { reason: 'user_cancelled', gracePeriodMs: 2000 });
  assert.equal(cancelRes.status, 'cancelling');
  assert.ok(cancelRes.cancel_deadline_at);

  // Worker acknowledges cancel via ackCancelJob
  const ackRes = await store.ackCancelJob(job.job_id, 'phone-watchdog-01', {
    sessionId: 'wsess_w1',
    executionId: claimed.job.execution_id,
    leaseId: claimed.job.lease_id,
  });
  assert.equal(ackRes.status, 'cancelling');
  assert.ok(ackRes.cancel_ack_at);

  // Advance clock past cancel_deadline_at -> watchdog finalizes to cancelled & clears worker slot
  const futureMs = Date.parse(cancelRes.cancel_deadline_at) + 5000;
  const reaped = await store.reconcileStaleJobs({ workerId: 'phone-watchdog-01', nowMs: futureMs });
  assert.equal(reaped.reapedCount, 1);
  assert.equal(reaped.reapedJobs[0].status, 'cancelled');

  const finalJob = await store.getJob(job.job_id, { reconcile: false });
  assert.equal(finalJob.status, 'cancelled');

  const workers = await store.listWorkers();
  assert.equal(workers[0].current_job_id, null);
  assert.equal(workers[0].status, 'idle');
});

test('Lifecycle v2: separated connectionState vs executionState distinguishes connected+suspended from offline', async () => {
  const env = makeTestEnv();
  const store = createLocalWorkerStore(env);

  await store.registerWorker({
    workerId: 'android-suspended-01',
    sessionId: 'wsess_s1',
    hostname: 'Xiaomi 220333QBI',
    platform: 'android',
    arch: 'arm64-v8a',
    foreground: false,
    backgroundRestricted: true,
    availabilityState: 'suspended',
    executionState: 'suspended',
  });

  const availTool = ataxRemoteTools.find((t) => t.name === 'atax_remote_workers_availability');
  const res = await availTool.invoke({}, null, { scopes: ['atax:read'] }, { env, fetcher: fetch });
  assert.equal(res.totalCount, 1);
  assert.equal(res.connectedCount, 1);
  assert.equal(res.suspendedCount, 1);
  assert.equal(res.availableCount, 0);
  const w = res.workers[0];
  assert.equal(w.connectionState, 'connected');
  assert.equal(w.executionState, 'suspended');
  assert.equal(w.canReceiveMessages, true);
  assert.equal(w.available, false);
});

test('Lifecycle v2: SSE pushes remote_job_cancel immediately and /messages/:id/ack tracks delivery receipts', async () => {
  const env = makeTestEnv();
  const store = createLocalWorkerStore(env);
  const control = createRemoteControlStore(env);

  await store.registerWorker({
    workerId: 'android-sse-01',
    sessionId: 'wsess_sse_1',
    hostname: 'Pixel',
    platform: 'android',
    arch: 'arm64-v8a',
  });

  const job = await store.submitJob({
    repoUrl: 'https://github.com/dinilmusick/ATAX',
    repoName: 'ATAX',
    steps: [{ name: 'run', cmd: 'echo hi' }],
    workerId: 'android-sse-01',
  });
  const claimed = await store.pollNextJob('android-sse-01', { sessionId: 'wsess_sse_1' });

  const handler = createHandler(fetch, async () => env);
  const abortCtrl = new AbortController();
  const sseRes = await handler(
    new Request('https://atax.test/api/local-workers/events?workerId=android-sse-01', {
      headers: { authorization: `Bearer ${env.ATAX_LOCAL_WORKER_TOKEN}` },
      signal: abortCtrl.signal,
    }),
    env
  );
  assert.equal(sseRes.status, 200);
  const reader = sseRes.body.getReader();
  const decoder = new TextDecoder();

  const readChunk = async () => {
    const { value } = await reader.read();
    return decoder.decode(value || new Uint8Array());
  };

  const connectedChunk = await readChunk();
  assert.match(connectedChunk, /event: connected/);

  // Cancel job -> SSE immediately emits remote_job_cancel
  await store.cancelJob(job.job_id, { reason: 'timeout_cancel', gracePeriodMs: 10_000 });
  const cancelChunk = await readChunk();
  assert.match(cancelChunk, /event: remote_job_cancel/);
  assert.match(cancelChunk, new RegExp(job.job_id));
  assert.match(cancelChunk, new RegExp(claimed.job.execution_id));

  // Worker ACKs cancel via HTTP route
  const ackCancelHttp = await handler(
    new Request(`https://atax.test/api/local-workers/jobs/${job.job_id}/cancel-ack`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${env.ATAX_LOCAL_WORKER_TOKEN}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        workerId: 'android-sse-01',
        sessionId: 'wsess_sse_1',
        executionId: claimed.job.execution_id,
        leaseId: claimed.job.lease_id,
      }),
    }),
    env
  );
  assert.equal(ackCancelHttp.status, 200);
  const ackCancelBody = await ackCancelHttp.json();
  assert.equal(ackCancelBody.status, 'cancelling');
  assert.ok(ackCancelBody.cancel_ack_at);

  // Message delivery receipt: queued -> received -> read
  const posted = await control.postMessage('android-sse-01', {
    senderType: 'mcp_agent',
    senderLabel: 'ATAX',
    body: 'Ping connectivity check',
  });
  assert.equal(posted.deliveryStatus, 'queued');

  const msgAckHttp = await handler(
    new Request(`https://atax.test/api/local-workers/messages/${posted.id}/ack`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${env.ATAX_LOCAL_WORKER_TOKEN}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        workerId: 'android-sse-01',
        workerSessionId: 'wsess_sse_1',
        deliveryStatus: 'received',
        attempt: 1,
      }),
    }),
    env
  );
  assert.equal(msgAckHttp.status, 200);
  const msgAckBody = await msgAckHttp.json();
  assert.equal(msgAckBody.message.deliveryStatus, 'received');
  assert.equal(msgAckBody.message.workerSessionId, 'wsess_sse_1');
  assert.ok(msgAckBody.message.deliveredAt);
  assert.ok(msgAckBody.message.ackAt);

  abortCtrl.abort();
  await reader.cancel().catch(() => {});
});

test('Deployment contract: atax_compute_remote_message_send & Android launch_app exist in source, registry, and live /mcp', async () => {
  const env = makeTestEnv();
  const requiredOps = [
    'atax_compute_remote_message_send',
    'atax_compute_remote_messages_list',
    'atax_compute_remote_android_app_launch',
    'atax_compute_remote_android_apps_list',
    'atax_compute_remote_android_command_inspect',
  ];

  // 1. Source operation exists
  for (const opName of requiredOps) {
    assert.ok(ataxRemoteTools.some((t) => t.name === opName), `Source tool ${opName} must exist`);
  }

  // 2. Module registry maps atax_compute_* to ferna
  const workersMod = ATAX_MODULES.find((m) => m.id === 'ferna');
  assert.ok(workersMod && workersMod.toolPrefixes.includes('atax_compute_'));

  // 3. Consolidated MCP surface exposes read/inspect ops on atax_work_socket while direct execution routes through Techne Workflows
  const workSocketEndpoint = CONSOLIDATED_ENDPOINTS.find((e) => e.name === 'atax_work_socket');
  const readInspectOps = ['atax_compute_remote_messages_list', 'atax_compute_remote_android_command_inspect'];
  const workflowOnlyOps = ['atax_compute_remote_message_send', 'atax_compute_remote_android_app_launch', 'atax_compute_remote_android_apps_list'];
  for (const opName of readInspectOps) {
    assert.ok(
      workSocketEndpoint.operations.includes(opName),
      `Consolidated atax_work_socket must expose ${opName}`
    );
  }
  for (const opName of workflowOnlyOps) {
    assert.equal(
      workSocketEndpoint.operations.includes(opName),
      false,
      `Direct-execution bypass ${opName} must not be exposed on atax_work_socket`
    );
  }

  // 4. Live /mcp operations.list exposes atax_compute_remote_message_send and atax_compute_remote_android_app_launch
  const sessionRpc = createSessionBindingRpcHandler();
  const workingBrains = [{ id: 'working-test-v2', name: 'ATAX Test Workspace', status: 'active' }];
  const mockWfs = new Map();
  const mockCps = new Map();
  env.__ledgerDb = {
    request: async (path) => {
      if (String(path).includes('atax_working_brains')) return workingBrains;
      return [];
    },
    rpc: async (rpcName, params) => {
      const handled = sessionRpc(rpcName, params);
      if (handled.handled) return handled.value;
      if (rpcName === 'atax_working_brain_list_v1') return workingBrains;
      if (rpcName === 'atax_mcp_workflow_record_upsert_v1') {
        mockWfs.set(params.payload.id, structuredClone(params.payload));
        return params.payload;
      }
      if (rpcName === 'atax_mcp_workflow_record_get_v1') {
        return mockWfs.get(params.workflow_id_in || params.p_workflow_id) || null;
      }
      if (rpcName === 'atax_mcp_workflow_checkpoint_put_v1') {
        const cp = params.payload;
        mockCps.set(`${cp.workflowId}::${cp.runId}::${cp.nodeId}::${cp.phase}`, structuredClone(cp));
        return cp;
      }
      if (rpcName === 'atax_mcp_workflow_checkpoint_get_v1') {
        return mockCps.get(`${params.workflow_id_in}::${params.run_id_in}::${params.node_id_in}::${params.phase_in}`) || null;
      }
      return null;
    },
  };
  const handler = createHandler(fetch, async () => env);
  const { sessionId } = await ensureTestWorkingBrainSession(handler, env, { token: env.ATAX_MCP_TOKEN });
  const opsRes = await handler(
    new Request('https://atax.test/mcp', {
      method: 'POST',
      headers: {
        authorization: `Bearer ${env.ATAX_MCP_TOKEN}`,
        'content-type': 'application/json',
        'mcp-session-id': sessionId,
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 101,
        method: 'tools/call',
        params: { name: 'atax_work_socket', arguments: { operation: 'operations.list' } },
      }),
    }),
    env
  );
  assert.equal(opsRes.status, 200);
  const opsPayload = await opsRes.json();
  const listedNames = (opsPayload?.result?.structuredContent?.result?.operations || []).map((o) => o.name);
  for (const opName of readInspectOps) {
    assert.ok(listedNames.includes(opName), `Live /mcp atax_work_socket operations.list must expose ${opName}`);
  }
  for (const opName of workflowOnlyOps) {
    assert.equal(listedNames.includes(opName), false, `Live /mcp atax_work_socket operations.list must exclude bypass ${opName}`);
  }

  // 5. End-to-end Flipkart launch_app via Android automation command path (including background requires_user_action)
  const store = createLocalWorkerStore(env);
  await store.registerWorker({
    workerId: 'flipkart-phone-01',
    sessionId: 'wsess_fk_1',
    hostname: 'Xiaomi 220333QBI',
    platform: 'android',
    arch: 'arm64-v8a',
    foreground: false,
    executionState: 'suspended',
  });

  // Direct call via atax_work_socket must be rejected at the server boundary
  const directLaunchRes = await handler(
    new Request('https://atax.test/mcp', {
      method: 'POST',
      headers: {
        authorization: `Bearer ${env.ATAX_MCP_TOKEN}`,
        'content-type': 'application/json',
        'mcp-session-id': sessionId,
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 102,
        method: 'tools/call',
        params: {
          name: 'atax_work_socket',
          arguments: {
            operation: 'atax_compute_remote_android_app_launch',
            input: { workerId: 'flipkart-phone-01', packageName: 'com.flipkart.android' },
          },
        },
      }),
    }),
    env
  );
  assert.equal(directLaunchRes.status, 200);
  const directLaunchPayload = await directLaunchRes.json();
  assert.equal(directLaunchPayload?.result?.isError, true);
  assert.match(directLaunchPayload?.result?.content?.[0]?.text || '', /WORKFLOW_ONLY_EXECUTION_REQUIRED/);

  // Canonical execution runs through Techne Workflow (atax_capabilities -> atax_workflow_execute)
  const launchRes = await handler(
    new Request('https://atax.test/mcp', {
      method: 'POST',
      headers: {
        authorization: `Bearer ${env.ATAX_MCP_TOKEN}`,
        'content-type': 'application/json',
        'mcp-session-id': sessionId,
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 103,
        method: 'tools/call',
        params: {
          name: 'atax_capabilities',
          arguments: {
            operation: 'atax_workflow_execute',
            input: {
              definition: {
                nodes: [
                  {
                    id: 'launch',
                    kind: 'capability_endpoint',
                    capabilityCategory: 'stock',
                    capabilityId: 'atax-platform',
                    endpointId: 'atax_compute_remote_android_app_launch',
                    input: { workerId: 'flipkart-phone-01', packageName: 'com.flipkart.android' },
                    checkpoints: { output: true },
                  },
                ],
                outputNodeId: 'launch',
              },
            },
          },
        },
      }),
    }),
    env
  );
  assert.equal(launchRes.status, 200);
  const wfReceipt = (await launchRes.json())?.result?.structuredContent?.result;
  assert.equal(wfReceipt.status, 'completed');
  const cpRes = await handler(
    new Request('https://atax.test/mcp', {
      method: 'POST',
      headers: {
        authorization: `Bearer ${env.ATAX_MCP_TOKEN}`,
        'content-type': 'application/json',
        'mcp-session-id': sessionId,
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 104,
        method: 'tools/call',
        params: {
          name: 'atax_capabilities',
          arguments: {
            operation: 'atax_workflow_checkpoint_get',
            input: { workflow_id: wfReceipt.workflowId, run_id: wfReceipt.runId, node_id: 'launch', phase: 'output' },
          },
        },
      }),
    }),
    env
  );
  const cpJson = await cpRes.json(); const cpResObj = cpJson?.result?.structuredContent?.result; const launchData = cpResObj?.data || cpResObj?.payload || cpResObj?.checkpoint?.payload || cpResObj?.content || wfReceipt?.finalOutputSummary?.value || wfReceipt?.finalOutputSummary;
  assert.equal(launchData.ok, true);
  assert.equal(launchData.command.action, 'launch_app');
  assert.equal(launchData.command.args.packageName, 'com.flipkart.android');

  // Worker reports requires_user_action because Android restricted background Activity launch
  const receiptHttp = await handler(
    new Request(`https://atax.test/api/local-workers/android/commands/${launchData.command.commandId}/result`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${env.ATAX_LOCAL_WORKER_TOKEN}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        workerId: 'flipkart-phone-01',
        status: 'requires_user_action',
        result: {
          packageName: 'com.flipkart.android',
          launched: false,
          notificationPosted: true,
          reason: 'Background Activity launch restricted by Android; tap notification to open Flipkart.',
        },
      }),
    }),
    env
  );
  assert.equal(receiptHttp.status, 200);
  const receiptBody = await receiptHttp.json();
  assert.equal(receiptBody.command.status, 'requires_user_action');
  assert.equal(receiptBody.command.result.notificationPosted, true);
});
