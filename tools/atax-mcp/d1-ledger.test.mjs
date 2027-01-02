import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  D1_HOT_STATE_TRANSPORT,
  D1HotStateError,
  createD1HotStateStore,
  isD1HotStateEnabled,
  openD1HotStateStore,
} from './d1-ledger.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

function createFakeD1() {
  const state = {
    runs: new Map(),
    dispatches: new Map(),
    outbox: new Map(),
    workers: new Map(),
    deletedExpired: 0,
  };

  return {
    state,
    prepare(sql) {
      let bound = [];
      const stmt = {
        bind(...args) {
          bound = args;
          return stmt;
        },
        async first() {
          if (sql.includes('SELECT 1 AS ok')) return { ok: 1 };
          return null;
        },
        async all() {
          if (sql.includes('FROM workflow_runs')) {
            return { results: Array.from(state.runs.values()) };
          }
          if (sql.includes('FROM remote_workers')) {
            return { results: Array.from(state.workers.values()) };
          }
          return { results: [] };
        },
        async run() {
          if (sql.includes('INSERT INTO workflow_runs')) {
            const [run_id, workflow_id, workflow_name, workflow_kind, workflow_revision, status, started_at, asset_uri, expires_at] = bound;
            state.runs.set(run_id, {
              run_id,
              workflow_id,
              workflow_name,
              workflow_kind,
              workflow_revision,
              status,
              duration_ms: 0,
              step_count: 0,
              started_at,
              completed_at: null,
              failure_json: null,
              output_summary_json: null,
              asset_uri,
              expires_at,
            });
            return { success: true, meta: { changes: 1 } };
          }
          if (sql.includes('UPDATE workflow_runs')) {
            const [status, duration_ms, step_count, completed_at, failure_json, output_summary_json, asset_uri, run_id] = bound;
            const prev = state.runs.get(run_id);
            if (prev) {
              Object.assign(prev, {
                status,
                duration_ms,
                step_count,
                completed_at,
                failure_json,
                output_summary_json,
                asset_uri: asset_uri ?? prev.asset_uri,
              });
            }
            return { success: true, meta: { changes: prev ? 1 : 0 } };
          }
          if (sql.includes('INSERT INTO workflow_dispatches')) {
            const [dispatch_id, run_id, node_id, target_class, target_worker_id, status, payload_json] = bound;
            state.dispatches.set(dispatch_id, { dispatch_id, run_id, node_id, target_class, target_worker_id, status, payload_json });
            return { success: true, meta: { changes: 1 } };
          }
          if (sql.includes('INSERT OR IGNORE INTO workflow_outbox_events')) {
            const [event_id, run_id, event_type, dispatch_id, node_id, target_class] = bound;
            state.outbox.set(event_id, { event_id, run_id, event_type, dispatch_id, node_id, target_class });
            return { success: true, meta: { changes: 1 } };
          }
          if (sql.includes('INSERT INTO remote_workers')) {
            const [worker_id, name, platform, status, capabilities_json, metadata_json, last_heartbeat_at] = bound;
            state.workers.set(worker_id, { worker_id, name, platform, status, capabilities_json, metadata_json, last_heartbeat_at });
            return { success: true, meta: { changes: 1 } };
          }
          if (sql.includes('DELETE FROM workflow_runs')) {
            state.deletedExpired += 2;
            return { success: true, meta: { changes: 2 } };
          }
          return { success: true, meta: { changes: 0 } };
        },
      };
      return stmt;
    },
  };
}

test('isD1HotStateEnabled respects explicit flag and validates ATAX_DB binding', () => {
  assert.equal(isD1HotStateEnabled({}), false);
  const d1 = createFakeD1();
  assert.equal(isD1HotStateEnabled({ ATAX_DB: d1 }), false);
  assert.equal(
    isD1HotStateEnabled({ ATAX_HOT_STATE_TRANSPORT: D1_HOT_STATE_TRANSPORT, ATAX_DB: d1 }),
    true
  );
  assert.throws(
    () => isD1HotStateEnabled({ ATAX_HOT_STATE_TRANSPORT: D1_HOT_STATE_TRANSPORT }),
    D1HotStateError
  );
});

test('D1 hot-state store handles workflow run lifecycle, dispatches, outbox, and TTL cleanup', async () => {
  const d1 = createFakeD1();
  const store = await openD1HotStateStore({ ATAX_DB: d1 });
  assert.equal(await store.ping(), true);

  await store.admitWorkflowRun({ runId: 'r_1', workflowId: 'w_1', workflowName: 'Test WF' });
  await store.recordDispatch({ dispatchId: 'd_1', runId: 'r_1', nodeId: 'n1' });
  await store.appendOutboxEvent({ eventId: 'e_1', runId: 'r_1', eventType: 'workflow.admitted' });
  await store.completeWorkflowRun({
    runId: 'r_1',
    status: 'completed',
    durationMs: 420,
    stepCount: 1,
    finalOutputSummary: { ok: true },
  });

  const history = await store.listWorkflowRunHistory({ limit: 10 });
  assert.equal(history.length, 1);
  assert.equal(history[0].status, 'completed');
  assert.equal(history[0].finalOutputSummary.ok, true);

  const cleaned = await store.cleanupExpiredRuns();
  assert.equal(cleaned.deleted, 2);
});

test('D1 hot-state store tracks remote worker heartbeats and marks stale workers offline', async () => {
  const d1 = createFakeD1();
  const store = createD1HotStateStore(d1);

  await store.upsertRemoteWorkerHeartbeat({
    workerId: 'linux-debianhunter',
    name: 'debianHunter',
    platform: 'linux',
    status: 'online',
    lastHeartbeatAt: new Date().toISOString(),
  });
  await store.upsertRemoteWorkerHeartbeat({
    workerId: 'stale-mac',
    name: 'Mac mini',
    platform: 'macos',
    status: 'online',
    lastHeartbeatAt: '2026-01-01T00:00:00.000Z',
  });

  const workers = await store.listRemoteWorkers({ staleAfterSeconds: 90 });
  const linux = workers.find((w) => w.workerId === 'linux-debianhunter');
  const stale = workers.find((w) => w.workerId === 'stale-mac');
  assert.equal(linux.status, 'online');
  assert.equal(stale.status, 'offline');
});

test('d1-ledger.mjs has zero direct R2 references and zero Hydra/Vault database coupling', () => {
  const src = fs.readFileSync(path.join(__dirname, 'd1-ledger.mjs'), 'utf8');
  assert.doesNotMatch(src, /r2\.cloudflarestorage\.com/i);
  assert.doesNotMatch(src, /\bR2Bucket\b/);
  assert.doesNotMatch(src, /\bATAX_BLOBS\b/);
  assert.doesNotMatch(src, /hydra_payload_refs/);
  assert.doesNotMatch(src, /provider_vault_accounts/);
});
