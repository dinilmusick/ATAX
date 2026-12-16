import test from 'node:test';
import assert from 'node:assert/strict';

import { handleLocalWorkerRequest } from './local-worker-routes.mjs';
import {
  createDistributedWorkflowDispatcher,
  createWorkflowDispatchStore,
} from './distributed-workflow-dispatcher.mjs';
import { createLocalWorkerStore } from './local-worker-store.mjs';
import {
  createHttpRemoteTransport,
  createInProcessRemoteTransport,
  createRemoteWorkflowExecutor,
} from '../remote-workflow-executor/remote-workflow-executor.mjs';
import { createLinuxRemoteAdapter } from '../remote-workflow-executor/adapters/linux-adapter.mjs';
import { createMacosRemoteAdapter } from '../remote-workflow-executor/adapters/macos-adapter.mjs';
import { createAndroidRemoteAdapter } from '../remote-workflow-executor/adapters/android-adapter.mjs';
import { createIosRemoteAdapter } from '../remote-workflow-executor/adapters/ios-adapter.mjs';
import { createCloudRemoteAdapter } from '../remote-workflow-executor/adapters/cloud-remote-adapter.mjs';
import {
  DISTRIBUTED_WORKFLOW_PROTOCOL,
  createExecutionEnvelope,
  normalizeExecutionTarget,
  selectExecutionPlacement,
} from '../../shared/distributed-workflow-contract.mjs';

const OWNER = 'principal-parity-owner';

test('Platform parity: Linux & macOS Remote adapters execute identical protocol over HTTP /api/remote/dispatches/*', async () => {
  const memStore = { workers: new Map(), jobs: new Map(), tokens: new Map(), enrollments: new Map(), listeners: new Set() };
  const dispatchStore = createWorkflowDispatchStore();
  const env = {
    ATAX_LOCAL_WORKER_TOKEN: 'test-remote-secret-token-12345',
    __localWorkerMemoryStore: memStore,
    __workflowDispatchStore: dispatchStore,
  };

  // Custom fetcher routed straight into handleLocalWorkerRequest (exercises real HTTP routes & auth!)
  const routeFetcher = async (url, init = {}) => {
    const req = new Request(url, init);
    return handleLocalWorkerRequest(req, env, fetch, null, new Map());
  };

  const httpTransport = createHttpRemoteTransport({
    baseUrl: 'https://atax-coordinator.local',
    authToken: 'test-remote-secret-token-12345',
    fetcher: routeFetcher,
  });

  const linuxWorker = createRemoteWorkflowExecutor({
    adapter: createLinuxRemoteAdapter({ workerId: 'linux-http-1', capabilities: ['bash', 'node'], ownerSubject: OWNER }),
    transport: httpTransport,
    executeNode: async (envelope) => ({ platform: 'linux', ok: true, x: envelope.inputs.value.x * 10 }),
  });

  const macosWorker = createRemoteWorkflowExecutor({
    adapter: createMacosRemoteAdapter({ workerId: 'macos-http-1', capabilities: ['swift', 'node'], ownerSubject: OWNER }),
    transport: httpTransport,
    executeNode: async (envelope) => ({ platform: 'darwin', ok: true, x: envelope.inputs.value.x * 100 }),
  });

  await linuxWorker.register();
  await macosWorker.register();
  await linuxWorker.heartbeat();
  await macosWorker.heartbeat();

  // Unauthorized request MUST be rejected with 401
  const unauthRes = await routeFetcher('https://atax-coordinator.local/api/remote/dispatches/poll', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ workerId: 'linux-http-1' }),
  });
  assert.equal(unauthRes.status, 401);

  // Create two pending dispatches targeting Linux and macOS respectively
  const linuxEnv = createExecutionEnvelope({
    workflowId: 'w_http12345678',
    runId: 'r_http12345678',
    nodeId: 'n_linux',
    target: { class: 'remote_device', workerId: 'linux-http-1' },
    inputs: { x: 4 },
    ownerSubject: OWNER,
  });
  const macEnv = createExecutionEnvelope({
    workflowId: 'w_http12345678',
    runId: 'r_http12345678',
    nodeId: 'n_macos',
    target: { class: 'remote_device', workerId: 'macos-http-1' },
    inputs: { x: 4 },
    ownerSubject: OWNER,
  });

  await dispatchStore.createDispatch(null, {
    dispatchId: linuxEnv.dispatchId,
    workflowId: linuxEnv.workflowId,
    runId: linuxEnv.runId,
    nodeId: linuxEnv.nodeId,
    ownerId: OWNER,
    attempt: 1,
    idempotencyKey: linuxEnv.idempotencyKey,
    logicalKey: linuxEnv.logicalIdempotencyKey,
    targetClass: 'remote_device',
    targetWorkerId: 'linux-http-1',
    envelope: linuxEnv,
  });
  await dispatchStore.createDispatch(null, {
    dispatchId: macEnv.dispatchId,
    workflowId: macEnv.workflowId,
    runId: macEnv.runId,
    nodeId: macEnv.nodeId,
    ownerId: OWNER,
    attempt: 1,
    idempotencyKey: macEnv.idempotencyKey,
    logicalKey: macEnv.logicalIdempotencyKey,
    targetClass: 'remote_device',
    targetWorkerId: 'macos-http-1',
    envelope: macEnv,
  });

  const [linuxRes, macRes] = await Promise.all([
    linuxWorker.pollAndExecuteOnce(),
    macosWorker.pollAndExecuteOnce(),
  ]);

  assert.equal(linuxRes.executed, true);
  assert.equal(linuxRes.receipt.status, 'succeeded');
  assert.deepEqual(linuxRes.receipt.output.value, { platform: 'linux', ok: true, x: 40 });
  assert.equal(linuxRes.submitRes.accepted, true);

  assert.equal(macRes.executed, true);
  assert.equal(macRes.receipt.status, 'succeeded');
  assert.deepEqual(macRes.receipt.output.value, { platform: 'darwin', ok: true, x: 400 });
  assert.equal(macRes.submitRes.accepted, true);

  // Verify GET /api/remote/dispatches/:dispatchId returns completed state
  const getRes = await routeFetcher(`https://atax-coordinator.local/api/remote/dispatches/${linuxEnv.dispatchId}`, {
    method: 'GET',
    headers: { authorization: 'Bearer test-remote-secret-token-12345' },
  });
  assert.equal(getRes.status, 200);
  const getJson = await getRes.json();
  assert.equal(getJson.dispatch.status, 'succeeded');
});

test('Platform parity: Android & iOS Remote adapters enforce OS background restrictions honestly', async () => {
  const memEnv = { __localWorkerMemoryStore: { workers: new Map(), jobs: new Map(), tokens: new Map(), enrollments: new Map(), listeners: new Set() } };
  const localWorkerStore = createLocalWorkerStore(memEnv, fetch);
  const dispatchStore = createWorkflowDispatchStore();
  const transport = createInProcessRemoteTransport({ localWorkerStore, dispatchStore });

  // Android starts suspended (Doze/backgrounded)
  const androidAdapter = createAndroidRemoteAdapter({
    workerId: 'android-pixel-1',
    capabilities: ['android_device'],
    initialState: 'suspended',
    boundedWindowSeconds: 120,
    ownerSubject: OWNER,
  });
  const androidExec = createRemoteWorkflowExecutor({
    adapter: androidAdapter,
    transport,
    executeNode: async (env) => ({ ranOn: 'android', ok: true, input: env.inputs.value }),
  });

  // iOS starts suspended
  const iosAdapter = createIosRemoteAdapter({
    workerId: 'ios-iphone-1',
    capabilities: ['ios_device'],
    initialState: 'suspended',
    bgTaskWindowSeconds: 25,
    ownerSubject: OWNER,
  });
  const iosExec = createRemoteWorkflowExecutor({
    adapter: iosAdapter,
    transport,
    executeNode: async (env) => ({ ranOn: 'ios', ok: true, input: env.inputs.value }),
  });

  await androidExec.register();
  await iosExec.register();

  // 1. While suspended, NEITHER Android nor iOS may poll or be selected by fleet placement
  const androidPollSuspended = await androidExec.pollAndExecuteOnce();
  assert.equal(androidPollSuspended.polled, false);
  assert.match(androidPollSuspended.reason, /suspended/);

  const iosPollSuspended = await iosExec.pollAndExecuteOnce();
  assert.equal(iosPollSuspended.polled, false);
  assert.match(iosPollSuspended.reason, /suspended/);

  const rawWorkers = await localWorkerStore.listWorkers();
  const placedSuspended = selectExecutionPlacement({
    placement: { mode: 'remote_required', platform: 'ios' },
    targets: rawWorkers,
    ownerSubject: OWNER,
  });
  assert.equal(placedSuspended.ok, false);
  assert.ok(placedSuspended.rejectedCandidates.some((c) => c.workerId === 'ios-iphone-1'));

  // 2. iOS enters bg_task_bounded (25s limit) -> rejects a 60s task, accepts a 10s task
  iosAdapter.setLifecycleState('bg_task_bounded');
  await iosExec.heartbeat();

  const longIosEnv = createExecutionEnvelope({
    workflowId: 'w_ios123456789',
    runId: 'r_ios123456789',
    nodeId: 'n_long',
    target: { class: 'remote_device', workerId: 'ios-iphone-1' },
    nodeSpec: { kind: 'capability_endpoint', timeoutMs: 60_000 },
    inputs: { task: 'too-long' },
    ownerSubject: OWNER,
  });
  const longIosReceipt = await iosExec.executeEnvelopeDirectly(longIosEnv);
  assert.equal(longIosReceipt.status, 'rejected');
  assert.equal(longIosReceipt.error.code, 'IOS_BG_WINDOW_EXCEEDED');

  const shortIosEnv = createExecutionEnvelope({
    workflowId: 'w_ios123456789',
    runId: 'r_ios123456789',
    nodeId: 'n_short',
    target: { class: 'remote_device', workerId: 'ios-iphone-1' },
    nodeSpec: { kind: 'capability_endpoint', timeoutMs: 10_000 },
    inputs: { task: 'quick-sync' },
    ownerSubject: OWNER,
  });
  const shortIosReceipt = await iosExec.executeEnvelopeDirectly(shortIosEnv);
  assert.equal(shortIosReceipt.status, 'succeeded');
  assert.equal(shortIosReceipt.output.value.ranOn, 'ios');

  // 3. Android transitions to foreground_service -> becomes eligible and executes
  androidAdapter.setLifecycleState('foreground_service');
  await androidExec.heartbeat();
  const updatedWorkers = await localWorkerStore.listWorkers();
  const placedAndroid = selectExecutionPlacement({
    placement: { mode: 'remote_required', platform: 'android' },
    targets: updatedWorkers,
    ownerSubject: OWNER,
  });
  assert.equal(placedAndroid.ok, true);
  assert.equal(placedAndroid.target.workerId, 'android-pixel-1');
});

test('Future Cloud Remote parity: Cloudflare & Vercel Remote targets join the fleet without coordinator or protocol changes', async () => {
  const cfAdapter = createCloudRemoteAdapter({
    workerId: 'cf-remote-edge-1',
    provider: 'cloudflare',
    endpointUrl: 'https://remote-edge.example.workers.dev',
    capabilities: ['edge_compute'],
    ownerSubject: OWNER,
  });
  const vercelAdapter = createCloudRemoteAdapter({
    workerId: 'vercel-remote-iad-1',
    provider: 'vercel',
    endpointUrl: 'https://remote-iad.example.vercel.app',
    capabilities: ['serverless_render'],
    ownerSubject: OWNER,
  });

  const cfExecutor = createRemoteWorkflowExecutor({
    adapter: cfAdapter,
    transport: { register: async () => ({}), heartbeat: async () => ({}) },
    executeNode: async (env) => ({ cloudProvider: 'cloudflare', input: env.inputs.value }),
  });
  const vercelExecutor = createRemoteWorkflowExecutor({
    adapter: vercelAdapter,
    transport: { register: async () => ({}), heartbeat: async () => ({}) },
    executeNode: async (env) => ({ cloudProvider: 'vercel', input: env.inputs.value }),
  });

  // Mock HTTP push fetcher routing to the Cloudflare/Vercel Remote executors
  const cloudFetcher = async (url, init) => {
    const envelope = JSON.parse(init.body);
    assert.equal(init.headers['x-atax-protocol'], DISTRIBUTED_WORKFLOW_PROTOCOL);
    const receipt = url.includes('workers.dev')
      ? await cfExecutor.executeEnvelopeDirectly(envelope)
      : await vercelExecutor.executeEnvelopeDirectly(envelope);
    return new Response(JSON.stringify(receipt), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  };

  const nowIso = new Date().toISOString();
  const dispatcher = createDistributedWorkflowDispatcher({
    dispatchStore: createWorkflowDispatchStore(),
    cloudRemoteTargets: [
      { ...cfAdapter.getRegistrationProfile(), status: 'active', last_heartbeat_at: nowIso },
      { ...vercelAdapter.getRegistrationProfile(), status: 'active', last_heartbeat_at: nowIso },
    ],
    fetcher: cloudFetcher,
  });

  const cfResult = await dispatcher.dispatchNode({
    db: null,
    principal: { id: OWNER },
    workflow: { id: 'w_cloud1234567', revision: 1 },
    run: { id: 'r_cloud1234567', workflowRevision: 1 },
    node: {
      id: 'edge_node',
      kind: 'capability_endpoint',
      capabilityId: 'general',
      endpointId: 'edge_op',
      placement: { mode: 'remote_required', targetClass: 'cloud_remote', requiredCapabilities: ['edge_compute'] },
    },
    nodeInput: { regionHint: 'TPE' },
  });

  assert.equal(cfResult.executedRemotely, true);
  assert.equal(cfResult.placement.workerId, 'cf-remote-edge-1');
  assert.deepEqual(cfResult.output, { cloudProvider: 'cloudflare', input: { regionHint: 'TPE' } });

  const vercelResult = await dispatcher.dispatchNode({
    db: null,
    principal: { id: OWNER },
    workflow: { id: 'w_cloud1234567', revision: 1 },
    run: { id: 'r_cloud1234567', workflowRevision: 1 },
    node: {
      id: 'render_node',
      kind: 'capability_endpoint',
      capabilityId: 'general',
      endpointId: 'render_op',
      placement: { mode: 'remote_required', targetClass: 'cloud_remote', requiredCapabilities: ['serverless_render'] },
    },
    nodeInput: { template: 'invoice' },
  });

  assert.equal(vercelResult.executedRemotely, true);
  assert.equal(vercelResult.placement.workerId, 'vercel-remote-iad-1');
  assert.deepEqual(vercelResult.output, { cloudProvider: 'vercel', input: { template: 'invoice' } });
});
