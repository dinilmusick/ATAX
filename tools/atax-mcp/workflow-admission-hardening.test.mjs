import test from 'node:test';
import assert from 'node:assert/strict';
import {
  normalizeWorkflowDefinition,
  normalizeWorkflowNode,
  validateWorkflowDefinition,
} from '../../shared/capability-workflow-contract.mjs';
import { serializeWorkflowRunSummary } from './capability-workflow-service.mjs';

const canonicalEndpointNode = {
  id: 'node-1',
  kind: 'capability_endpoint',
  capabilityCategory: 'stock',
  capabilityId: 'atax_github_file_get',
  endpointId: 'github_file_get',
  input: { repository: 'dinilmusick/ATAX', path: 'wrangler.toml' },
};

test('normalizeWorkflowDefinition canonicalizes legacy alias fields (type/config/category)', () => {
  const legacy = {
    nodes: [
      {
        id: 'node-1',
        type: 'capability_endpoint',
        category: 'stock',
        capabilityId: 'atax_github_file_get',
        endpointId: 'github_file_get',
        config: { repository: 'dinilmusick/ATAX', path: 'wrangler.toml' },
      },
    ],
    edges: [],
  };
  const normalized = normalizeWorkflowDefinition(legacy);
  const node = normalized.nodes[0];
  assert.equal(node.kind, 'capability_endpoint');
  assert.equal(node.capabilityCategory, 'stock');
  assert.deepEqual(node.input, { repository: 'dinilmusick/ATAX', path: 'wrangler.toml' });
  assert.ok(!('type' in node), 'alias field type must be removed');
  assert.ok(!('config' in node), 'alias field config must be removed');
  assert.ok(!('category' in node), 'alias field category must be removed');
  // Input definition must not be mutated
  assert.equal(legacy.nodes[0].type, 'capability_endpoint');
  assert.equal(legacy.nodes[0].config !== undefined, true);
});

test('normalizeWorkflowDefinition prefers canonical fields when both alias and canonical exist', () => {
  const node = normalizeWorkflowNode({
    id: 'n',
    kind: 'branch',
    type: 'capability_endpoint',
    input: { a: 1 },
    config: { b: 2 },
  });
  assert.equal(node.kind, 'branch');
  assert.deepEqual(node.input, { a: 1 });
  assert.ok(!('type' in node));
  assert.ok(!('config' in node));
});

test('validateWorkflowDefinition rejects legacy alias fields instead of silently admitting them', () => {
  const legacyDef = {
    nodes: [
      {
        id: 'node-1',
        type: 'capability_endpoint',
        capabilityId: 'atax_github_file_get',
        endpointId: 'github_file_get',
        config: { repository: 'dinilmusick/ATAX' },
      },
    ],
    edges: [],
  };
  const result = validateWorkflowDefinition(legacyDef);
  assert.equal(result.valid, false);
  assert.ok(
    result.errors.some((e) => e.includes('legacy alias field "type"')),
    `expected alias error for type, got: ${result.errors.join(' | ')}`
  );
  assert.ok(
    result.errors.some((e) => e.includes('legacy alias field "config"')),
    `expected alias error for config, got: ${result.errors.join(' | ')}`
  );
});

test('validateWorkflowDefinition accepts the normalized form of a legacy alias payload', () => {
  const legacyDef = {
    nodes: [
      {
        id: 'node-1',
        type: 'capability_endpoint',
        category: 'stock',
        capabilityId: 'atax_github_file_get',
        endpointId: 'github_file_get',
        config: { repository: 'dinilmusick/ATAX' },
      },
    ],
    edges: [],
  };
  const result = validateWorkflowDefinition(normalizeWorkflowDefinition(legacyDef));
  assert.equal(result.valid, true, result.errors.join(' | '));
});

test('serializeWorkflowRunSummary unifies cache-style and RPC-style run records into one shape', () => {
  const cacheStyle = {
    id: 'r_1',
    workflowId: 'w_1',
    workflowRevision: 2,
    ownerId: 'owner-1',
    status: 'admitted',
    startedAt: '2026-12-30T09:00:00.000Z',
    updatedAt: '2026-12-30T09:00:00.000Z',
    completedAt: null,
    nodeSummaries: [],
    finalOutputSummary: null,
    failure: null,
  };
  const rpcStyle = {
    id: 'r_1',
    workflowId: 'w_1',
    workflowRevision: 2,
    ownerId: 'owner-1',
    status: 'admitted',
    // PostgREST timestamptz with microseconds
    startedAt: '2026-12-30T09:00:00.123456+00:00',
    completedAt: null,
    nodeSummaries: [],
    finalOutputSummary: null,
    failure: null,
    durationMs: null,
  };
  const a = serializeWorkflowRunSummary(cacheStyle);
  const b = serializeWorkflowRunSummary(rpcStyle);
  assert.deepEqual(Object.keys(a).sort(), Object.keys(b).sort());
  assert.equal(a.ownerId, 'owner-1');
  assert.equal(b.ownerId, 'owner-1');
  assert.equal(a.stepCount, 0);
  assert.equal(b.stepCount, 0);
  // Timestamps normalized to millisecond ISO regardless of source precision
  assert.equal(a.startedAt, '2026-12-30T09:00:00.000Z');
  assert.equal(b.startedAt, '2026-12-30T09:00:00.123Z');
  assert.match(b.startedAt, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
});

test('serializeWorkflowRunSummary derives stepCount from nodeSummaries when stepCount absent', () => {
  const summary = serializeWorkflowRunSummary({
    id: 'r_1',
    status: 'running',
    nodeSummaries: [{ nodeId: 'a' }, { nodeId: 'b' }],
  });
  assert.equal(summary.stepCount, 2);
  assert.equal(summary.durationMs, 0);
  assert.equal(summary.completedAt, null);
});
