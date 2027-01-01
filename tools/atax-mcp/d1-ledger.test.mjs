import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

import { createD1Fetch, createD1LedgerDb } from './d1-ledger.mjs';
import { openLedger } from './data-api-ledger.mjs';

function fakeD1() {
  return {
    prepare() {
      return {
        bind() {
          return {
            async all() { return { results: [] }; },
            async first() { return null; },
            async run() { return { success: true }; },
          };
        },
      };
    },
  };
}

test('D1 transport handles canonical health RPC without Supabase', async () => {
  const db = await createD1LedgerDb(fakeD1(), { MCP_OWNER_SUBJECT: 'owner-test' });
  const result = await db.rpc('atax_mcp_ledger_health_v1', {});
  assert.deepEqual(result, { transport: 'cloudflare-d1', status: 'ok' });
});

test('openLedger selects D1 when ATAX_DB binding exists', async () => {
  const db = await openLedger({ ATAX_DB: fakeD1(), MCP_OWNER_SUBJECT: 'owner-test' });
  const result = await db.rpc('atax_mcp_ledger_health_v1', {});
  assert.deepEqual(result, { transport: 'cloudflare-d1', status: 'ok' });
});

test('oversized records are rejected instead of being stored directly in D1', async () => {
  const fetcher = createD1Fetch(fakeD1(), {});
  const response = await fetcher('https://d1.internal/rest/v1/test_records', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ id: 'oversized', payload: 'x'.repeat(140 * 1024) }),
  });
  assert.equal(response.status, 413);
  const body = await response.json();
  assert.equal(body.code, 'PAYLOAD_REQUIRES_HYDRA');
});

test('D1 state schema and Wrangler config contain no R2 binding', () => {
  const wrangler = fs.readFileSync('wrangler.toml', 'utf8');
  const schema = fs.readFileSync('scripts/d1-state-schema.sql', 'utf8');
  assert.match(wrangler, /binding\s*=\s*"ATAX_DB"/);
  assert.match(wrangler, /database_name\s*=\s*"atax-state"/);
  assert.doesNotMatch(wrangler, /r2_buckets|R2_BUCKET|r2_binding/i);
  assert.match(schema, /CREATE TABLE IF NOT EXISTS atax_state_records/);
  assert.match(schema, /hydra/i);
});
