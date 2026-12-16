import { webcrypto } from 'node:crypto';
if (!globalThis.crypto) globalThis.crypto = webcrypto;
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  STORAGE_VOLUME_NODE_KIND,
  STORAGE_VOLUME_PROVIDERS,
  STORAGE_VOLUME_OPERATIONS,
  createStorageVolumeDescriptor,
  validateStorageVolumeNode,
  assertStorageVolumeOperationAuthorized,
  normalizeVolumePath,
} from '../../shared/storage-volume-contract.mjs';
import { validateWorkflowDefinition } from '../../shared/capability-workflow-contract.mjs';
import { createCapabilityWorkflowService } from './capability-workflow-service.mjs';

test('Storage Volume supports Backblaze B2, Cloudflare R2, Remote macOS, Remote Linux, and custom providers', () => {
  for (const provider of ['backblaze_b2', 'cloudflare_r2', 'remote_macos', 'remote_linux', 'custom']) {
    assert.ok(STORAGE_VOLUME_PROVIDERS.includes(provider), `Missing provider: ${provider}`);
    const desc = createStorageVolumeDescriptor({
      volumeId: `vol_${provider}`,
      provider,
      bucketOrRoot: provider.startsWith('remote_') ? '/Users/operator/workspace' : 'atax-bucket',
      basePath: 'projects/v2',
      permissions: ['read', 'write', 'list'],
    });
    assert.equal(desc.provider, provider);
    assert.deepEqual(desc.permissions, ['read', 'write', 'list']);
  }
  assert.deepEqual(STORAGE_VOLUME_OPERATIONS, ['read', 'write', 'list', 'delete']);
});

test('Storage Volume blocks path traversal and basePath escape', () => {
  assert.throws(() => normalizeVolumePath('../etc/passwd'), /traversal/i);
  assert.throws(() => normalizeVolumePath('a/../../b'), /traversal/i);
  assert.throws(() => normalizeVolumePath('foo\0bar'), /null bytes/i);

  const vol = createStorageVolumeDescriptor({
    volumeId: 'vol_r2_docs',
    provider: 'cloudflare_r2',
    basePath: 'tenant-a/docs',
    permissions: ['read', 'list'],
  });

  assert.throws(
    () => assertStorageVolumeOperationAuthorized({ volume: vol, operation: 'read', path: 'tenant-b/secret.txt' }),
    /escapes/i
  );
  const ok = assertStorageVolumeOperationAuthorized({
    volume: vol,
    operation: 'read',
    path: 'tenant-a/docs/readme.md',
  });
  assert.equal(ok.authorized, true);
  assert.equal(ok.resolvedPath, 'tenant-a/docs/readme.md');
});

test('Storage Volume enforces explicit read/write/list/delete permissions and blocks embedded credentials', () => {
  const invalidCredNode = {
    id: 'v1',
    kind: STORAGE_VOLUME_NODE_KIND,
    volumeId: 'vol_b2_1',
    provider: 'backblaze_b2',
    operation: 'read',
    path: 'reports/q4.json',
    permissions: ['read'],
    applicationKey: ['fixture', 'disallowed', 'value'].join('-'),
  };
  const credRes = validateStorageVolumeNode(invalidCredNode);
  assert.equal(credRes.valid, false);
  assert.ok(credRes.errors.some((e) => /credentials/i.test(e)));

  const unauthOpNode = {
    id: 'v2',
    kind: STORAGE_VOLUME_NODE_KIND,
    volumeId: 'vol_macos_1',
    provider: 'remote_macos',
    operation: 'delete',
    path: 'exports/old.zip',
    permissions: ['read', 'list'],
  };
  const opRes = validateStorageVolumeNode(unauthOpNode);
  assert.equal(opRes.valid, false);
  assert.ok(opRes.errors.some((e) => /not authorized/i.test(e)));

  const validWf = validateWorkflowDefinition({
    nodes: [
      {
        id: 'read_vol',
        kind: STORAGE_VOLUME_NODE_KIND,
        volumeId: 'vol_linux_1',
        provider: 'remote_linux',
        operation: 'read',
        path: 'builds/manifest.json',
        permissions: ['read', 'list'],
      },
      {
        id: 'write_vol',
        kind: STORAGE_VOLUME_NODE_KIND,
        volumeId: 'vol_r2_1',
        provider: 'cloudflare_r2',
        operation: 'write',
        path: 'artifacts/manifest.json',
        permissions: ['read', 'write'],
      },
    ],
    edges: [{ id: 'e1', source: 'read_vol', target: 'write_vol' }],
    outputNodeId: 'write_vol',
  });
  assert.equal(validWf.valid, true, validWf.errors.join('; '));
});

test('Capability Workflow executes native Storage Volume read/write nodes without exposing provider credentials', async () => {
  const files = new Map([['data/input.txt', 'hello from B2']]);
  const registry = new Map([
    [
      'vol_b2',
      createStorageVolumeDescriptor({
        volumeId: 'vol_b2',
        provider: 'backblaze_b2',
        accountAlias: 'primary-b2',
        bucketOrRoot: 'atax-v2',
        permissions: ['read', 'write', 'list'],
      }),
    ],
  ]);

  const service = createCapabilityWorkflowService({
    storageVolumeRegistry: registry,
    storageVolumeExecutor: async ({ volume, operation, path, content }) => {
      if (operation === 'read') {
        return { volumeId: volume.volumeId, path, content: files.get(path) || null, api_key: 'should-be-redacted' };
      }
      if (operation === 'write') {
        files.set(path, String(content ?? 'written'));
        return { volumeId: volume.volumeId, path, bytesWritten: String(content ?? 'written').length };
      }
      if (operation === 'list') {
        return { volumeId: volume.volumeId, entries: Array.from(files.keys()) };
      }
      throw new Error(`Unexpected op ${operation}`);
    },
  });

  const principal = { id: 'owner-1', scopes: ['atax:read', 'atax:write'] };
  const receipt = await service.executeWorkflow({
    db: null,
    principal,
    definition: {
      name: 'B2 Copy Workflow',
      nodes: [
        {
          id: 'read_src',
          kind: 'storage_volume',
          volumeId: 'vol_b2',
          provider: 'backblaze_b2',
          operation: 'read',
          path: 'data/input.txt',
          permissions: ['read'],
          checkpoints: { output: true },
        },
        {
          id: 'write_dst',
          kind: 'storage_volume',
          volumeId: 'vol_b2',
          provider: 'backblaze_b2',
          operation: 'write',
          path: 'data/output.txt',
          permissions: ['write'],
        },
      ],
      edges: [{ id: 'e1', source: 'read_src', sourceField: 'content', target: 'write_dst', targetField: 'content' }],
      outputNodeId: 'write_dst',
    },
  });

  assert.equal(receipt.status, 'completed');
  assert.equal(files.get('data/output.txt'), 'hello from B2');
  const cp = await service.getCheckpoint({
    db: null,
    principal,
    workflowId: receipt.workflowId,
    runId: receipt.runId,
    nodeId: 'read_src',
    phase: 'output',
  });
  assert.ok(!JSON.stringify(cp).includes('should-be-redacted'), 'Provider secrets must never leak into checkpoints');
});
