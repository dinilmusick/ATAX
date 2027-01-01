#!/usr/bin/env node
/**
 * Read-only Supabase -> ATAX D1 state exporter.
 *
 * Requirements:
 *   ATAX_SUPABASE_URL
 *   ATAX_SUPABASE_SECRET_KEY
 * Optional:
 *   ATAX_HYDRA_URL
 *   ATAX_HYDRA_AUTHORIZATION
 *   ATAX_OWNER_SUBJECT
 *   ATAX_D1_EXPORT_PATH
 *
 * Oversized rows are serialized into Hydra and only compact metadata plus
 * hydra_ref are emitted into the D1 JSONL stream. This script never calls R2.
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';

const PAGE_SIZE = 500;
const COMPACT_ROW_BYTES = 64 * 1024;
const MAX_TABLES = 220;

const EXCLUDED_TABLES = new Set([
  'vault.secrets',
  'atax_private.provider_credentials',
  'atax_private.provider_secrets',
  'atax_private.credentials',
]);

async function discoverTables() {
  const base = env('ATAX_SUPABASE_URL').replace(/\/+$/, '');
  const key = env('ATAX_SUPABASE_SECRET_KEY');
  if (!base || !key) throw new Error('ATAX_SUPABASE_URL and ATAX_SUPABASE_SECRET_KEY are required');
  const response = await fetch(base + '/rest/v1/', {
    headers: {
      apikey: key,
      Authorization: 'Bearer ' + key,
      Accept: 'application/json',
    },
  });
  if (!response.ok) {
    throw new Error('Supabase OpenAPI discovery failed (HTTP ' + response.status + ')');
  }
  const openapi = await response.json();
  const paths = Object.keys(openapi?.paths || {});
  const tables = paths
    .filter((p) => /^\\/[^/]+$/.test(p))
    .map((p) => p.slice(1))
    .filter((name) => name && !name.startsWith('rpc/') && !EXCLUDED_TABLES.has(name))
    .filter((name) => /^([A-Za-z0-9_]+\\.)?[A-Za-z0-9_]+$/.test(name))
    .filter((name) => {
      const schema = name.includes('.') ? name.split('.')[0] : 'public';
      return schema === 'public' || schema === 'atax_private';
    });
  return [...new Set(tables)].sort();
}
  }
  return { ...keep, ...hydraRef };
}

async function main() {
  const output = env('ATAX_D1_EXPORT_PATH', path.resolve('atax-d1-state.jsonl'));
  await fs.mkdir(path.dirname(output), { recursive: true });

  const tables = await discoverTables();
  const manifest = {
    kind: 'manifest',
    version: 2,
    exportedAt: new Date().toISOString(),
    supabaseProject: env('ATAX_SUPABASE_PROJECT_ID') || null,
    tableCount: tables.length,
    compactRowThresholdBytes: COMPACT_ROW_BYTES,
    hydraRequiredForOversizedRows: true,
    includesProviderSecrets: false,
    excludedSecretTables: [...EXCLUDED_TABLES],
    tables,
  };
  const file = await fs.open(output, 'w');
  await file.write(JSON.stringify(manifest) + '\n');

  const counts = {};
  let totalRows = 0;
  try {
    for (const table of tables) {
      let offset = 0;
      let tableCount = 0;
      while (true) {
        const rows = await supabaseGet(table, '&limit=' + PAGE_SIZE + '&offset=' + offset);
        if (rows.length === 0) break;
        for (const row of rows) {
          const recordKey = stableKey(row);
          const jsonText = JSON.stringify(row);
          let hydraRef = null;
          if (Buffer.byteLength(jsonText, 'utf8') > COMPACT_ROW_BYTES) {
            hydraRef = await writeHydra(table, recordKey, jsonText);
          }
          const compact = compactRow(row, hydraRef);
          const compactJson = JSON.stringify(compact);
          if (Buffer.byteLength(compactJson, 'utf8') > 128 * 1024) {
            throw new Error('Record remains too large after Hydra compaction: ' + table + '/' + recordKey);
          }
          const meta = indexFields(compact);
          await file.write(
            JSON.stringify({
              kind: 'row',
              table,
              sourceSchema: table.split('.')[0],
              recordKey,
              ...meta,
              row: compact,
              sourceRowBytes: Buffer.byteLength(jsonText, 'utf8'),
            }) + '\n',
          );
          tableCount += 1;
          totalRows += 1;
        }
        offset += rows.length;
        if (rows.length < PAGE_SIZE) break;
      }
      counts[table] = tableCount;
      process.stderr.write(table + ': ' + tableCount + '\n');
    }
  } finally {
    await file.close();
  }

  const report = {
    output,
    exportedAt: new Date().toISOString(),
    tableCount: TABLES.length,
    totalRows,
    counts,
  };
  await fs.writeFile(
    output + '.manifest.json',
    JSON.stringify({ ...manifest, ...report }, null, 2),
    'utf8',
  );
  process.stdout.write(JSON.stringify(report, null, 2) + '\n');
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
