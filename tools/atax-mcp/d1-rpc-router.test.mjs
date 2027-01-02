import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  handleD1HotRpc,
  isD1HotStateEnabled,
  wrapLedgerWithD1HotState,
} from './d1-rpc-router.mjs';
import {
  HYDRA_D1_DEFAULTS,
  createHydraD1MetadataClient,
  resolveHydraD1Config,
} from './hydra-d1-metadata.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

/** Minimal zero-dependency D1 mock supporting our exact prepared queries. */
function createMockD1() {
  const tables = {
    atax_action_context_records: new Map(),
    atax_context_retrieval_cache: new Map(),
    atax_capability_workflows: new Map(),
    capability_workflow_runs: new Map(),
    workflow_node_dispatches: new Map(),
    workflow_event_outbox: new Map(),
    capability_workflow_checkpoints: new Map(),
  };

  function prepare(sql) {
    const norm = sql.replace(/\s+/g, ' ').trim();
    const stmt = {
      binds: [],
      bind(...args) {
        stmt.binds = args;
        return stmt;
      },
      async first() {
        const res = await stmt.all();
        return res.results[0] ?? null;
      },
      async all() {
        const b = stmt.binds;
        if (norm.startsWith('SELECT * FROM atax_action_context_records WHERE action_id = ?')) {
          const row = tables.atax_action_context_records.get(b[0]);
          return { results: row ? [{ ...row }] : [] };
        }
        if (norm.startsWith('SELECT * FROM atax_context_retrieval_cache WHERE cache_key = ?')) {
          const row = tables.atax_context_retrieval_cache.get(b[0]);
          if (row && b.length >= 3 && (row.principal_id !== b[1] || row.client_id !== b[2])) {
            return { results: [] };
          }
          return { results: row ? [{ ...row }] : [] };
        }
        if (norm.startsWith('SELECT principal_id, client_id FROM atax_context_retrieval_cache WHERE cache_key = ?')) {
          const row = tables.atax_context_retrieval_cache.get(b[0]);
          return { results: row ? [{ principal_id: row.principal_id, client_id: row.client_id }] : [] };
        }
        if (norm.startsWith('SELECT * FROM atax_capability_workflows WHERE id = ?')) {
          const row = tables.atax_capability_workflows.get(b[0]);
          return { results: row ? [{ ...row }] : [] };
        }
        if (norm.startsWith('SELECT * FROM capability_workflow_runs WHERE owner_subject = ? AND workflow_id = ? AND idempotency_key = ?')) {
          const found = [...tables.capability_workflow_runs.values()].find(
            (r) => r.owner_subject === b[0] && r.workflow_id === b[1] && r.idempotency_key === b[2],
          );
          return { results: found ? [{ ...found }] : [] };
        }
        if (norm.startsWith('SELECT * FROM capability_workflow_runs WHERE id = ?')) {
          const row = tables.capability_workflow_runs.get(b[0]);
          return { results: row ? [{ ...row }] : [] };
        }
        if (norm.startsWith('SELECT * FROM workflow_node_dispatches WHERE dispatch_id = ?')) {
          const row = tables.workflow_node_dispatches.get(b[0]);
          return { results: row ? [{ ...row }] : [] };
        }
        if (norm.startsWith('SELECT * FROM workflow_node_dispatches WHERE status = \'pending\'')) {
          const found = [...tables.workflow_node_dispatches.values()].find(
            (r) => r.status === 'pending' && !r.cancel_requested && (!r.target_worker_id || r.target_worker_id === b[0]),
          );
          return { results: found ? [{ ...found }] : [] };
        }
        return { results: [] };
      },
      async run() {
        const b = stmt.binds;
        if (norm.startsWith('INSERT INTO atax_action_context_records')) {
          tables.atax_action_context_records.set(b[0], {
            action_id: b[0],
            principal_id: b[1],
            client_id: b[2],
            action_name: b[3],
            working_brain_id: b[4],
            semantic_tags_json: b[5],
            action_metadata_json: b[6],
            action_result_summary_json: b[7],
            created_at: b[8],
            expires_at: b[9],
            last_accessed_at: null,
          });
          return { meta: { changes: 1 } };
        }
        if (norm.startsWith('UPDATE atax_action_context_records SET last_accessed_at = ?')) {
          const row = tables.atax_action_context_records.get(b[1]);
          if (row) row.last_accessed_at = b[0];
          return { meta: { changes: row ? 1 : 0 } };
        }
        if (norm.startsWith('INSERT INTO atax_context_retrieval_cache')) {
          tables.atax_context_retrieval_cache.set(b[0], {
            cache_key: b[0],
            principal_id: b[1],
            client_id: b[2],
            lookup_mode: b[3],
            action_id: b[4],
            working_brain_id: b[5],
            input_fingerprint: b[6],
            source_revisions_json: b[7],
            retrieval_spec_json: b[8],
            context_payload_json: b[9],
            created_at: b[10],
            expires_at: b[11],
            hit_count: 0,
            last_hit_at: null,
          });
          return { meta: { changes: 1 } };
        }
        if (norm.startsWith('UPDATE atax_context_retrieval_cache SET hit_count = ?')) {
          const row = tables.atax_context_retrieval_cache.get(b[2]);
          if (row) {
            row.hit_count = b[0];
            row.last_hit_at = b[1];
          }
          return { meta: { changes: row ? 1 : 0 } };
        }
        if (norm.startsWith('INSERT INTO atax_capability_workflows')) {
          tables.atax_capability_workflows.set(b[0], {
            id: b[0],
            kind: 'temporary',
            owner_subject: b[1],
            task_id: b[2],
            slug: b[3],
            name: b[4],
            description: b[5],
            definition_json: b[6],
            tags_json: b[7],
            revision: b[8],
            status: b[9],
            last_run_id: b[10],
            created_at: b[11],
            updated_at: b[12],
            expires_at: b[13],
          });
          return { meta: { changes: 1 } };
        }
        if (norm.startsWith('INSERT OR IGNORE INTO capability_workflow_runs')) {
          if (!tables.capability_workflow_runs.has(b[0])) {
            tables.capability_workflow_runs.set(b[0], {
              id: b[0],
              workflow_id: b[1],
              workflow_revision: b[2],
              definition_snapshot_json: b[3],
              owner_subject: b[4],
              status: b[5],
              node_summaries_json: '[]',
              correlation_id: b[6],
              idempotency_key: b[7],
              inputs_snapshot_json: b[8],
              budgets_json: b[9],
              admitted_at: b[10],
              execution_mode: b[11],
              started_at: b[12],
              updated_at: b[13],
              expires_at: b[14],
            });
          }
          return { meta: { changes: 1 } };
        }
        if (norm.startsWith('INSERT OR IGNORE INTO workflow_node_dispatches')) {
          if (!tables.workflow_node_dispatches.has(b[1])) {
            tables.workflow_node_dispatches.set(b[1], {
              id: b[0],
              dispatch_id: b[1],
              workflow_id: b[2],
              run_id: b[3],
              node_id: b[4],
              owner_subject: b[5],
              attempt: b[6],
              idempotency_key: b[7],
              logical_key: b[8],
              target_class: b[9],
              target_worker_id: b[10],
              status: 'pending',
              fencing_token: b[11],
              envelope_json: b[12],
              cancel_requested: 0,
              created_at: b[19],
              updated_at: b[20],
            });
          }
          return { meta: { changes: 1 } };
        }
        if (norm.startsWith('INSERT OR IGNORE INTO workflow_event_outbox')) {
          tables.workflow_event_outbox.set(b[0], { event_id: b[0], status: 'pending' });
          return { meta: { changes: 1 } };
        }
        if (norm.startsWith('UPDATE workflow_node_dispatches SET status = \'accepted\'')) {
          const row = tables.workflow_node_dispatches.get(b[7]);
          if (row) {
            row.status = 'accepted';
            row.target_worker_id = b[0];
            row.fencing_token = b[1];
            row.lease_expires_at = b[2];
            row.envelope_json = b[6];
          }
          return { meta: { changes: row ? 1 : 0 } };
        }
        return { meta: { changes: 0 } };
      },
    };
    return stmt;
  }

  return { prepare, tables };
}

test('isD1HotStateEnabled requires both ATAX_DB binding and cloudflare-d1 transport flag', () => {
  const db = createMockD1();
  assert.equal(isD1HotStateEnabled({}), false);
  assert.equal(isD1HotStateEnabled({ ATAX_DB: db }), false);
  assert.equal(isD1HotStateEnabled({ ATAX_HOT_STATE_TRANSPORT: 'cloudflare-d1' }), false);
  assert.equal(isD1HotStateEnabled({ ATAX_DB: db, ATAX_HOT_STATE_TRANSPORT: 'cloudflare-d1' }), true);
});

test('D1 hot-state router handles context, temporary workflow, and admit/claim RPCs without touching Supabase', async () => {
  const db = createMockD1();
  const supabaseCalls = [];
  const baseLedger = {
    async rpc(fn, args) {
      supabaseCalls.push({ fn, args });
      return { fromSupabase: true, fn };
    },
    async request(p, o) {
      supabaseCalls.push({ path: p, options: o });
      return { fromSupabase: true, path: p };
    },
  };
  const ledger = wrapLedgerWithD1HotState(db, baseLedger);

  // 1. Context action register & get stay on D1
  const reg = await ledger.rpc('atax_context_action_register_v1', {
    action_id_in: 'act-1234',
    principal_id_in: 'user-1',
    action_name_in: 'atax_workflow',
  });
  assert.equal(reg.ok, true);
  assert.equal(reg.status, 'registered');
  const got = await ledger.rpc('atax_context_action_get_v1', {
    action_id_in: 'act-1234',
    principal_id_in: 'user-1',
  });
  assert.equal(got.found, true);
  assert.equal(got.record.action_id, 'act-1234');

  // 2. Temporary workflow upsert stays on D1, saved workflow falls through to Supabase
  const tmpWf = await ledger.rpc('atax_mcp_workflow_record_upsert_v1', {
    owner_subject_in: 'user-1',
    payload: { id: 'w_tmp1', kind: 'temporary', name: 'Temp', definition: { nodes: [] } },
  });
  assert.equal(tmpWf.id, 'w_tmp1');
  assert.equal(tmpWf.kind, 'temporary');
  assert.equal(supabaseCalls.length, 0);

  const savedWf = await ledger.rpc('atax_mcp_workflow_record_upsert_v1', {
    owner_subject_in: 'user-1',
    payload: { id: 'w_saved1', kind: 'saved', name: 'Saved' },
  });
  assert.equal(savedWf.fromSupabase, true);
  assert.equal(supabaseCalls.length, 1);

  // 3. Durable admission & dispatch claim stay on D1 (including idempotent replay)
  const admit1 = await ledger.rpc('atax_mcp_workflow_admit_v1', {
    owner_subject_in: 'user-1',
    payload: {
      runId: 'r_1',
      workflowId: 'w_tmp1',
      idempotencyKey: 'idem-1',
      dispatches: [{ dispatchId: 'd_1', nodeId: 'n1', idempotencyKey: 'r_1:n1:1' }],
      outboxEvents: [{ eventId: 'e_1', eventType: 'workflow.admitted', idempotencyKey: 'e_1' }],
    },
  });
  assert.equal(admit1.admitted, true);
  assert.equal(admit1.idempotentReplay, false);

  const admit2 = await ledger.rpc('atax_mcp_workflow_admit_v1', {
    owner_subject_in: 'user-1',
    payload: { runId: 'r_2', workflowId: 'w_tmp1', idempotencyKey: 'idem-1' },
  });
  assert.equal(admit2.idempotentReplay, true);
  assert.equal(admit2.runId, 'r_1');

  const claimed = await ledger.rpc('atax_mcp_workflow_dispatch_claim_v1', {
    worker_id_in: 'worker-a',
  });
  assert.equal(claimed.dispatch_id, 'd_1');
  assert.equal(claimed.status, 'accepted');
  assert.equal(claimed.fencing_token, 2);

  // 4. Cold/Auth/Vault RPCs fall through to Supabase
  const runtimeCfg = await ledger.rpc('atax_mcp_runtime_config_v1', {});
  assert.equal(runtimeCfg.fromSupabase, true);
  assert.equal(supabaseCalls.length, 2);
});

test('Hydra D1 metadata client is strictly isolated onto hydra-metadata (DEXTRO1N1LAEVO)', () => {
  const cfg = resolveHydraD1Config({});
  assert.equal(cfg.databaseName, 'hydra-metadata');
  assert.equal(cfg.databaseId, HYDRA_D1_DEFAULTS.databaseId);
  assert.notEqual(cfg.databaseId, '6c2e7da4-196b-4167-acac-1c260bd11a7f');
  assert.notEqual(cfg.accountId, '66d0445d1a4373ff430e092c2ffb8f87');
  const client = createHydraD1MetadataClient({});
  assert.equal(client.config.transport, 'unconfigured');
});

test('wrangler.toml binds atax-state D1 with cloudflare-d1 transport and zero direct R2 bindings', () => {
  const toml = fs.readFileSync(path.join(__dirname, 'wrangler.toml'), 'utf8');
  assert.match(toml, /ATAX_HOT_STATE_TRANSPORT\s*=\s*"cloudflare-d1"/);
  assert.match(toml, /binding\s*=\s*"ATAX_DB"/);
  assert.match(toml, /database_name\s*=\s*"atax-state"/);
  assert.match(toml, /database_id\s*=\s*"6c2e7da4-196b-4167-acac-1c260bd11a7f"/);
  assert.doesNotMatch(toml, /\[\[r2_buckets\]\]/);
});
