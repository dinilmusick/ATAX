import test from 'node:test';
import assert from 'node:assert/strict';

import {
  classifyNodeComputeDestination,
  extractNodeTargetWorkerId,
  isRemoteChunkEligibleNode,
  mapEndpointToRemoteOp,
  normalizeRemoteDispatchInputs,
  toWorkflowChunkNodeSpec,
} from './remote-workflow-chunks.mjs';

test('remote_workflow launch_application targets the explicitly pinned worker', () => {
  const node = {
    id: 'launch',
    kind: 'remote_workflow',
    operation: 'launch_application',
    workerId: 'linux-debianhunter',
    placement: { mode: 'remote_required', targetClass: 'remote_device' },
    input: {
      appName: 'firefox-esr',
      url: 'https://www.youtube.com/watch?v=8J64LrTnzHM',
      windowHint: 'YouTube',
      processHint: 'firefox-esr',
      verifyPlayback: true,
      verifyTimeoutMs: 15000,
    },
  };

  assert.equal(extractNodeTargetWorkerId(node), 'linux-debianhunter');
  assert.equal(isRemoteChunkEligibleNode(node), true);

  const destination = classifyNodeComputeDestination(node);
  assert.equal(destination.targetClass, 'remote_device');
  assert.equal(destination.workerId, 'linux-debianhunter');
  assert.equal(destination.destinationKey, 'remote_device:linux-debianhunter');
});

test('canonical prepared app operation remains eligible when only workerId is specified', () => {
  const node = {
    id: 'launch',
    kind: 'remote_workflow',
    operation: 'remote.app.launch_application',
    workerId: 'linux-debianhunter',
    input: { appName: 'firefox-esr', url: 'https://example.com' },
  };

  assert.equal(isRemoteChunkEligibleNode(node), true);
  assert.equal(classifyNodeComputeDestination(node).destinationKey, 'remote_device:linux-debianhunter');
  assert.equal(mapEndpointToRemoteOp(node), 'remote.app.launch_application');
});

test('remote_workflow launch_application maps to the prepared local session capability', () => {
  const node = {
    id: 'launch',
    kind: 'remote_workflow',
    operation: 'launch_application',
    workerId: 'linux-debianhunter',
    placement: { mode: 'remote_required', targetClass: 'remote_device' },
    input: {
      appName: 'firefox-esr',
      url: 'https://www.youtube.com/watch?v=8J64LrTnzHM',
      windowHint: 'YouTube',
      processHint: 'firefox-esr',
      verifyPlayback: true,
      verifyTimeoutMs: 15000,
    },
  };

  assert.equal(mapEndpointToRemoteOp(node), 'remote.app.launch_application');

  const expectedRequest = { ...node.input };
  const normalized = normalizeRemoteDispatchInputs(node, node.input, 'remote_device');
  assert.deepEqual(normalized, {
    operation: 'remote.app.launch_application',
    request: expectedRequest,
  });

  const nodeSpec = toWorkflowChunkNodeSpec(node, { targetClass: 'remote_device' });
  assert.equal(nodeSpec.operation, 'remote.app.launch_application');
  assert.deepEqual(nodeSpec.input, normalized);
});

test('remote_workflow launch_application preserves a request envelope and strips worker routing fields', () => {
  const node = {
    id: 'launch',
    kind: 'remote_workflow',
    operation: 'launch_application',
    workerId: 'linux-debianhunter',
    placement: { mode: 'remote_required', targetClass: 'remote_device' },
    input: {},
  };
  const request = {
    appName: 'firefox-esr',
    url: 'https://www.youtube.com/watch?v=8J64LrTnzHM',
    verifyPlayback: true,
  };

  const normalized = normalizeRemoteDispatchInputs(node, {
    workerId: 'linux-debianhunter',
    operation: 'launch_application',
    request,
  }, 'remote_device');

  assert.deepEqual(normalized, {
    operation: 'remote.app.launch_application',
    request,
  });
});
