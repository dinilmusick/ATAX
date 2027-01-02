import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  D1_DATABASE_TRANSPORT,
  D1LedgerError,
  createD1LedgerDb,
  isD1TransportEnabled,
  openD1Ledger,
} from './d1-ledger.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

function createFakeD1() {
  const state = {
    settings: [
      { key: 'MCP_OWNER_SUBJECT', value: 'owner-1', scope: 'owner' },
      { key: 'SOCKET_MODEL_ID', value: 'gemini-2.5', scope: 'socket' },
    ],
    accounts: [
      {
        provider: 'cloudflare',
        alias: 'TODADJP',
        account_id: '66d0445d1a4373ff430e092c2ffb8f87',
        token: 'cf-test-token-1234567890',
        metadata_json: '{}',
        enabled: 1,
      },
    ],
    hydraRefs: new Map(),
    artifacts: new Map(),
    deletedExpiredRuns: 0,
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
          if (sql.includes('FROM hydra_payload_refs')) {
            return state.hydraRefs.get(bound[0]) || null;
          }
          if (sql.includes('FROM capability_artifacts')) {
            return state.artifacts.get(bound[0]) || null;
          }
          return null;
        },
        async all() {
          if (sql.includes('FROM mcp_runtime_settings')) {
            const rows = bound.length
              ? state.settings.filter((r) => r.scope === bound[0])
              : state.settings;
            return { results: rows };
          }
          if (sql.includes('FROM provider_vault_accounts')) {
            return { results: state.accounts.filter((a) => a.enabled === 1) };
          }
          return { results: [] };
        },
        async run() {
          if (sql.includes('INSERT INTO hydra_payload_refs')) {
            const [ref_id, drive_id, logical_path, asset_id, content_type, byte_size, sha256, owner_subject] = bound;
            state.hydraRefs.set(ref_id, {
              ref_id,
              drive_id,
              logical_path,
              asset_id,
              content_type,
              byte_size,
              sha256,
              owner_subject,
            });
            return { success: true, meta: { changes: 1 } };
          }
          if (sql.includes('INSERT INTO capability_artifacts')) {
            const [artifact_id, slug, category, provider, metadata_json, hydra_ref, sha256, size_bytes] = bound;
            state.artifacts.set(slug, {
              artifact_id,
              slug,
              category,
              provider,
              metadata_json,
              hydra_ref,
              sha256,
              size_bytes,
              updated_at: '2027-01-02T00:00:00.000Z',
            });
            return { success: true, meta: { changes: 1 } };
          }
          if (sql.includes('DELETE FROM workflow_runs')) {
            state.deletedExpiredRuns += 3;
            return { success: true, meta: { changes: 3 } };
          }
          return { success: true, meta: { changes: 0 } };
        },
      };
      return stmt;
    },
  };
}

test('isD1TransportEnabled respects explicit flag and validates ATAX_DB binding', () => {
  assert.equal(isD1TransportEnabled({}), false);
  const d1 = createFakeD1();
  assert.equal(isD1TransportEnabled({ ATAX_DB: d1 }), false);
  assert.equal(
    isD1TransportEnabled({ ATAX_DATABASE_TRANSPORT: D1_DATABASE_TRANSPORT, ATAX_DB: d1 }),
    true
  );
  assert.throws(
    () => isD1TransportEnabled({ ATAX_DATABASE_TRANSPORT: D1_DATABASE_TRANSPORT }),
    D1LedgerError
  );
});

test('openD1Ledger supports ping and runtime/socket config RPCs', async () => {
  const d1 = createFakeD1();
  const db = await openD1Ledger({ ATAX_DB: d1 });
  assert.equal(await db.ping(), true);

  const runtimeCfg = await db.rpc('atax_mcp_runtime_config_v1', {});
  assert.equal(runtimeCfg.settings.MCP_OWNER_SUBJECT, 'owner-1');
  assert.equal(runtimeCfg.accounts.length, 1);
  assert.equal(runtimeCfg.accounts[0].alias, 'TODADJP');

  const socketCfg = await db.rpc('atax_mcp_socket_config_v1', {});
  assert.equal(socketCfg.SOCKET_MODEL_ID, 'gemini-2.5');
  assert.equal(socketCfg.MCP_OWNER_SUBJECT, undefined);
});

test('capability artifacts are stored exclusively via Hydra abstraction and never direct R2', async () => {
  const d1 = createFakeD1();
  const hydraStore = new Map();
  const hydraClient = {
    async writeAsset({ drive_id, logical_path, content }) {
      const assetId = `hasset_${hydraStore.size + 1}`;
      hydraStore.set(`${drive_id}:${logical_path}`, { assetId, content });
      return { asset_id: assetId };
    },
    async readAsset({ drive_id, logical_path }) {
      const entry = hydraStore.get(`${drive_id}:${logical_path}`);
      return { content: entry?.content ?? null };
    },
  };

  const db = createD1LedgerDb(d1, { hydraClient });
  const payload = { manifest: 'cap-v1', endpoints: ['a', 'b'], largeBlob: 'x'.repeat(10_000) };

  const saved = await db.rpc('atax_capability_artifact_upsert_v1', {
    artifact_id: 'art_1',
    slug: 'demo-capability',
    category: 'custom',
    content: payload,
  });

  assert.equal(saved.hydraRef, 'href_cap_demo-capability');
  assert.equal(hydraStore.size, 1);
  assert.equal(d1.state.artifacts.get('demo-capability').hydra_ref, 'href_cap_demo-capability');

  const loaded = await db.rpc('atax_capability_artifact_get_v1', { slug: 'demo-capability' });
  assert.deepEqual(loaded.content, payload);
});

test('cleanupExpiredRuns deletes expired temporary workflow runs', async () => {
  const d1 = createFakeD1();
  const db = createD1LedgerDb(d1);
  const result = await db.rpc('atax_cleanup_expired_runs_v1', { now_iso: '2027-01-02T06:00:00.000Z' });
  assert.equal(result.deleted, 3);
});

test('d1-ledger.mjs contains zero direct Cloudflare R2 bindings or S3 calls', () => {
  const src = fs.readFileSync(path.join(__dirname, 'd1-ledger.mjs'), 'utf8');
  assert.doesNotMatch(src, /r2\.cloudflarestorage\.com/i);
  assert.doesNotMatch(src, /\bR2Bucket\b/);
  assert.doesNotMatch(src, /\bATAX_BLOBS\b/);
});
