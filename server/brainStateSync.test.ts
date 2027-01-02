import test from 'node:test';
import assert from 'node:assert/strict';
import {
  getBrainState,
  hydrateWorkflowFromRemote,
  listWorkflows,
  resetBrainState,
  setBrainState,
} from '../tools/atax-mcp/brain-store.mjs';
import {
  hydrateBrainStateFromSupabase,
  persistBrainStateToSupabase,
  resetBrainStateSyncCacheForTests,
  syncWorkflowRecordsDiffToSupabase,
  BRAIN_STATE_ROW_SLUG,
  type BrainSyncLedger,
} from './brainStateSync.ts';

const TEST_ENV = {
  ATAX_SUPABASE_URL: 'https://vcaerawuwffziufvpbvw.supabase.co',
  ATAX_SUPABASE_SECRET_KEY: 'sb_secret_test_key_0123456789abcdef',
};

test('hydrateBrainStateFromSupabase pulls remote state into an empty isolate', async () => {
  resetBrainState('all');
  resetBrainStateSyncCacheForTests();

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

  const fakeLedger: BrainSyncLedger = {
    request: async (path: string) => {
      assert.match(path, new RegExp(BRAIN_STATE_ROW_SLUG));
      return [
        {
          slug: BRAIN_STATE_ROW_SLUG,
          updated_at: '2026-12-01T10:00:00.000Z',
          metadata: { kind: 'atax_brain_substrate_state', version: 1, state: remoteSnapshot },
        },
      ];
    },
    rpc: async () => {
      throw new Error('Unexpected rpc call');
    },
  };

  const res = await hydrateBrainStateFromSupabase(TEST_ENV, {
    force: true,
    ledgerFactory: async () => fakeLedger,
  });
  assert.equal(res.hydrated, true);
  assert.equal(res.source, 'remote');
  assert.equal(res.pushed, false);

  const local = getBrainState();
  assert.equal(local.attachedCapabilities.length, 1);
  assert.equal(local.attachedCapabilities[0].targetId, 'skill-cap:23');
  assert.equal(local.customEdges.length, 1);
});

test('hydrateBrainStateFromSupabase seeds Supabase when remote row is missing and local store has data', async () => {
  resetBrainState('all');
  resetBrainStateSyncCacheForTests();

  setBrainState({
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
  const fakeLedger: BrainSyncLedger = {
    request: async () => [],
    rpc: async (name: string, params: Record<string, unknown> = {}) => {
      rpcCalls.push({ name, params });
      return null;
    },
  };

  const res = await hydrateBrainStateFromSupabase(TEST_ENV, {
    force: true,
    ledgerFactory: async () => fakeLedger,
  });
  assert.equal(res.hydrated, true);
  assert.equal(res.source, 'local_pushed');
  assert.equal(res.pushed, true);
  assert.equal(rpcCalls.length, 1);
  assert.equal(rpcCalls[0].name, 'atax_mcp_workflow_upsert_v1');
  const payload = rpcCalls[0].params.payload as { slug: string; status: string; metadata: { state: { stickyNotes: Array<{ id: string }> } } };
  assert.equal(payload.slug, BRAIN_STATE_ROW_SLUG);
  assert.equal(payload.status, 'archived');
  assert.equal(payload.metadata.state.stickyNotes[0].id, 'note-seed-1');
});

test('persistBrainStateToSupabase upserts latest Brain store snapshot', async () => {
  resetBrainState('all');
  resetBrainStateSyncCacheForTests();
  setBrainState({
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
  const res = await persistBrainStateToSupabase(TEST_ENV, {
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

test('hydrateBrainStateFromSupabase applies newer empty remote reset over stale local state', async () => {
  resetBrainState('all');
  resetBrainStateSyncCacheForTests();

  setBrainState({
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

  const fakeLedger: BrainSyncLedger = {
    request: async () => [
      {
        slug: BRAIN_STATE_ROW_SLUG,
        updated_at: newerResetTs,
        metadata: {
          kind: 'atax_brain_substrate_state',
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

  const res = await hydrateBrainStateFromSupabase(TEST_ENV, {
    ledgerFactory: async () => fakeLedger,
  });
  assert.equal(res.hydrated, true);
  assert.equal(res.source, 'remote');
  assert.equal(getBrainState().stickyNotes.length, 0);
});

test('syncWorkflowRecordsDiffToSupabase marks removed workflows deleted and upserts added workflows', async () => {
  resetBrainState('all');
  resetBrainStateSyncCacheForTests();

  setBrainState({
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
    getBrainState() as Record<string, unknown>,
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

test('hydrateWorkflowFromRemote and listWorkflows exclude internal substrate sentinel rows', () => {
  resetBrainState('all');
  resetBrainStateSyncCacheForTests();

  const brainStateRow = hydrateWorkflowFromRemote({
    slug: BRAIN_STATE_ROW_SLUG,
    name: 'ATAX Brain State',
    status: 'archived',
    updated_at: '2027-01-01T00:00:00.000Z',
  });
  const visualStateRow = hydrateWorkflowFromRemote({
    slug: '__atax_visual_substrate_state__',
    name: 'ATAX Visual Substrate State',
    status: 'archived',
    updated_at: '2027-01-01T00:00:00.000Z',
  });
  assert.equal(brainStateRow, null);
  assert.equal(visualStateRow, null);

  setBrainState({
    workflows: [
      {
        id: '__atax_visual_substrate_state__',
        name: 'ATAX Visual Substrate State',
        description: '',
        status: 'archived',
        createdAt: '2027-01-01T00:00:00.000Z',
        updatedAt: '2027-01-01T00:00:00.000Z',
      },
      {
        id: 'wf-real',
        name: 'Real Workflow',
        description: 'Actual workflow',
        status: 'active',
        createdAt: '2027-01-01T00:00:00.000Z',
        updatedAt: '2027-01-01T00:00:00.000Z',
      },
    ],
  });

  const listed = listWorkflows();
  assert.deepEqual(
    listed.map((wf: { id: string }) => wf.id),
    ['wf-real'],
  );
});
