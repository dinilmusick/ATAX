import test from 'node:test';
import assert from 'node:assert/strict';
import {
  getVisualState,
  resetVisualState,
  setVisualState,
} from '../tools/atax-mcp/visual-store.mjs';
import {
  hydrateVisualStateFromSupabase,
  persistVisualStateToSupabase,
  resetVisualStateSyncCacheForTests,
  syncWorkflowRecordsDiffToSupabase,
  VISUAL_STATE_ROW_SLUG,
  type VisualSyncLedger,
} from './visualStateSync.ts';

const TEST_ENV = {
  ATAX_SUPABASE_URL: 'https://vcaerawuwffziufvpbvw.supabase.co',
  ATAX_SUPABASE_SECRET_KEY: 'sb_secret_test_key_0123456789abcdef',
};

test('hydrateVisualStateFromSupabase pulls remote state into an empty isolate', async () => {
  resetVisualState('all');
  resetVisualStateSyncCacheForTests();

  const remoteSnapshot = {
    version: 1,
    updatedAt: '2026-12-01T10:00:00.000Z',
    attachedCapabilities: [
      {
        id: 'attcap-1',
        scopeKey: 'visions:root',
        kind: 'capability',
        targetId: 'skill-cap:23',
        targetSlug: 'agent-systems-engineering',
        title: 'AI Agent and Tooling Engineering',
        x: 320,
        y: 120,
      },
    ],
    customEdges: [
      {
        id: 'cedge-1',
        scopeKey: 'visions:root',
        source: 'attcap-1',
        target: 'c464aa50-7364-46d6-b2ec-1ea11669c331',
      },
    ],
  };

  const fakeLedger: VisualSyncLedger = {
    request: async (path: string) => {
      assert.match(path, new RegExp(VISUAL_STATE_ROW_SLUG));
      return [
        {
          slug: VISUAL_STATE_ROW_SLUG,
          updated_at: '2026-12-01T10:00:00.000Z',
          metadata: { kind: 'atax_visual_substrate_state', version: 1, state: remoteSnapshot },
        },
      ];
    },
    rpc: async () => {
      throw new Error('Unexpected rpc call');
    },
  };

  const res = await hydrateVisualStateFromSupabase(TEST_ENV, {
    force: true,
    ledgerFactory: async () => fakeLedger,
  });
  assert.equal(res.hydrated, true);
  assert.equal(res.source, 'remote');
  assert.equal(res.pushed, false);

  const local = getVisualState();
  assert.equal(local.attachedCapabilities.length, 1);
  assert.equal(local.attachedCapabilities[0].targetId, 'skill-cap:23');
  assert.equal(local.customEdges.length, 1);
});

test('hydrateVisualStateFromSupabase seeds Supabase when remote row is missing and local store has data', async () => {
  resetVisualState('all');
  resetVisualStateSyncCacheForTests();

  setVisualState({
    stickyNotes: [
      {
        id: 'note-seed-1',
        scopeKey: 'visions:root',
        text: 'Seed note',
        color: '#FEF08A',
        x: 50,
        y: 60,
        width: 200,
        height: 150,
      },
    ],
  });

  const rpcCalls: Array<{ name: string; params: Record<string, unknown> }> = [];
  const fakeLedger: VisualSyncLedger = {
    request: async () => [],
    rpc: async (name: string, params: Record<string, unknown> = {}) => {
      rpcCalls.push({ name, params });
      return null;
    },
  };

  const res = await hydrateVisualStateFromSupabase(TEST_ENV, {
    force: true,
    ledgerFactory: async () => fakeLedger,
  });
  assert.equal(res.hydrated, true);
  assert.equal(res.source, 'local_pushed');
  assert.equal(res.pushed, true);
  assert.equal(rpcCalls.length, 1);
  assert.equal(rpcCalls[0].name, 'atax_mcp_workflow_upsert_v1');
  const payload = rpcCalls[0].params.payload as { slug: string; status: string; metadata: { state: { stickyNotes: Array<{ id: string }> } } };
  assert.equal(payload.slug, VISUAL_STATE_ROW_SLUG);
  assert.equal(payload.status, 'archived');
  assert.equal(payload.metadata.state.stickyNotes[0].id, 'note-seed-1');
});

test('persistVisualStateToSupabase upserts latest visual store snapshot', async () => {
  resetVisualState('all');
  resetVisualStateSyncCacheForTests();
  setVisualState({
    workflows: [
      {
        id: 'wf-1',
        name: 'Flow 1',
        description: '',
        status: 'draft',
        createdAt: '2026-12-01T00:00:00.000Z',
        updatedAt: '2026-12-01T00:00:00.000Z',
      },
    ],
  });

  const rpcCalls: Array<{ name: string; params: Record<string, unknown> }> = [];
  const res = await persistVisualStateToSupabase(TEST_ENV, {
    ledgerFactory: async () => ({
      request: async () => [],
      rpc: async (name: string, params: Record<string, unknown> = {}) => {
        rpcCalls.push({ name, params });
        return null;
      },
    }),
  });
  assert.equal(res.persisted, true);
  assert.equal(rpcCalls.length, 1);
  assert.equal(rpcCalls[0].name, 'atax_mcp_workflow_upsert_v1');
});

test('hydrateVisualStateFromSupabase applies newer empty remote reset over stale local state', async () => {
  resetVisualState('all');
  resetVisualStateSyncCacheForTests();

  setVisualState({
    stickyNotes: [
      {
        id: 'note-stale-1',
        scopeKey: 'visions:root',
        text: 'Stale note',
        color: '#FEF08A',
        x: 10,
        y: 20,
        width: 200,
        height: 150,
      },
    ],
  });

  const newerResetTs = new Date(Date.now() + 60_000).toISOString();
  const emptyRemoteSnapshot = {
    version: 1,
    updatedAt: newerResetTs,
    stickyNotes: [],
    groupBoxes: [],
    branchingNodes: [],
    customDomainNodes: [],
    objectVariables: [],
    fieldBreakNodes: [],
    evalNodes: [],
    customEdges: [],
    workflows: [],
  };

  const fakeLedger: VisualSyncLedger = {
    request: async () => [
      {
        slug: VISUAL_STATE_ROW_SLUG,
        updated_at: newerResetTs,
        metadata: {
          kind: 'atax_visual_substrate_state',
          version: 1,
          updatedAt: newerResetTs,
          state: emptyRemoteSnapshot,
        },
      },
    ],
    rpc: async () => {
      throw new Error('Unexpected rpc call');
    },
  };

  const res = await hydrateVisualStateFromSupabase(TEST_ENV, {
    ledgerFactory: async () => fakeLedger,
  });
  assert.equal(res.hydrated, true);
  assert.equal(res.source, 'remote');
  assert.equal(getVisualState().stickyNotes.length, 0);
});

test('syncWorkflowRecordsDiffToSupabase marks removed workflows deleted and upserts added workflows', async () => {
  resetVisualState('all');
  resetVisualStateSyncCacheForTests();

  setVisualState({
    workflows: [
      {
        id: 'wf-new',
        name: 'New Flow',
        description: '',
        status: 'active',
        createdAt: '2026-12-01T00:00:00.000Z',
        updatedAt: '2026-12-01T00:00:00.000Z',
      },
    ],
  });

  const rpcCalls: Array<{ name: string; params: Record<string, unknown> }> = [];
  await syncWorkflowRecordsDiffToSupabase(
    TEST_ENV,
    {
      workflows: [{ id: 'wf-removed', name: 'Old Flow' }],
    },
    getVisualState() as Record<string, unknown>,
    {
      ledgerFactory: async () => ({
        request: async () => [],
        rpc: async (name: string, params: Record<string, unknown> = {}) => {
          rpcCalls.push({ name, params });
          return null;
        },
      }),
    }
  );

  assert.equal(rpcCalls.length, 2);
  const deletedPayload = rpcCalls[0].params.payload as { slug: string; metadata: { deleted?: boolean } };
  assert.equal(deletedPayload.slug, 'wf-removed');
  assert.equal(deletedPayload.metadata.deleted, true);

  const upsertedPayload = rpcCalls[1].params.payload as { slug: string; name: string };
  assert.equal(upsertedPayload.slug, 'wf-new');
  assert.equal(upsertedPayload.name, 'New Flow');
});
