#!/usr/bin/env node
/**
 * Import atax-d1-state.jsonl into Cloudflare D1 using the D1 query API.
 * No D1 import endpoint is used and no R2 service is referenced.
 */
import fs from 'node:fs';
import readline from 'node:readline';
import path from 'node:path';

const DEFAULT_DB_ID = '6c2e7da4-196b-4167-acac-1c260bd11a7f';
const BATCH_SIZE = 50;

function env(name, fallback = '') {
  return String(process.env[name] ?? fallback).trim();
}

const accountId = env('CLOUDFLARE_ACCOUNT_ID', env('CF_ACCOUNT_ID'));
const token = env('CLOUDFLARE_API_TOKEN', env('CF_API_TOKEN'));
const databaseId = env('ATAX_D1_DATABASE_ID', DEFAULT_DB_ID);
const input = env('ATAX_D1_EXPORT_PATH', path.resolve('atax-d1-state.jsonl'));

if (!accountId || !token) {
  console.error('CLOUDFLARE_ACCOUNT_ID and CLOUDFLARE_API_TOKEN are required');
  process.exit(2);
}

async function d1Query(sql, params = []) {
  const url =
    'https://api.cloudflare.com/client/v4/accounts/' +
    encodeURIComponent(accountId) +
    '/d1/database/' +
    encodeURIComponent(databaseId) +
    '/query';

  const response = await fetch(url, {
    method: 'POST',
    headers: {
      Authorization: 'Bearer ' + token,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ sql, params }),
  });
  const text = await response.text();
  const body = text ? JSON.parse(text) : null;
  if (!response.ok || !body?.success) {
    throw new Error(
      'Cloudflare D1 query failed (HTTP ' +
      response.status +
      '): ' +
      text.slice(0, 1000),
    );
  }
  return body.result || [];
}

async function applySchema() {
  const schemaPath = path.resolve('scripts/d1-state-schema.sql');
  const schema = fs.readFileSync(schemaPath, 'utf8');
  await d1Query(schema, []);
}

function canonicalTable(table) {
  const raw = String(table || '');
  return raw.startsWith('public.') ? raw.slice(7) : raw;
}

function paramValue(value) {
  return value === null || value === undefined ? '' : String(value);
}

function rowsToSql(rows) {
  const statements = [];
  const params = [];
  for (const item of rows) {
    const table = canonicalTable(item.table);
    const row = item.row || {};
    const fields = [
      item.recordKey,
      item.owner_subject ?? row.owner_subject ?? row.ownerSubject ?? null,
      item.field_id ?? row.id ?? null,
      item.field_workflow_id ?? row.workflow_id ?? row.workflowId ?? null,
      item.field_run_id ?? row.run_id ?? row.runId ?? null,
      item.field_node_id ?? row.node_id ?? row.nodeId ?? null,
      item.field_session_id ?? row.session_id ?? row.sessionId ?? null,
      item.field_cache_key ?? row.cache_key ?? row.cacheKey ?? null,
      item.field_provider ?? row.provider ?? null,
      item.field_alias ?? row.alias ?? null,
      item.field_slug ?? row.slug ?? null,
      item.field_status ?? row.status ?? null,
      JSON.stringify(row),
      row.updated_at ?? row.updatedAt ?? new Date().toISOString(),
      row.expires_at ?? row.expiresAt ?? null,
    ];
    const offset = params.length;
    params.push(
      table,
      ...fields.map(paramValue),
    );
    const placeholders = Array.from({ length: 15 }, (_v, i) => '?' + (offset + i + 2));
    statements.push(
      '(?)',
    );
  }

  const valuesSql = [];
  let cursor = 0;
  for (const item of rows) {
    valuesSql.push(
      '(' +
      [
        '?' + (cursor + 1),
        '?' + (cursor + 2),
        '?' + (cursor + 3),
        '?' + (cursor + 4),
        '?' + (cursor + 5),
        '?' + (cursor + 6),
        '?' + (cursor + 7),
        '?' + (cursor + 8),
        '?' + (cursor + 9),
        '?' + (cursor + 10),
        '?' + (cursor + 11),
        '?' + (cursor + 12),
        '?' + (cursor + 13),
        '?' + (cursor + 14),
        '?' + (cursor + 15),
        '?' + (cursor + 16),
      ].join(',') +
      ')',
    );
    cursor += 16;
  }

  const flat = [];
  for (const item of rows) {
    const table = canonicalTable(item.table);
    const row = item.row || {};
    flat.push(
      table,
      paramValue(item.recordKey),
      paramValue(item.owner_subject ?? row.owner_subject ?? row.ownerSubject),
      paramValue(item.field_id ?? row.id),
      paramValue(item.field_workflow_id ?? row.workflow_id ?? row.workflowId),
      paramValue(item.field_run_id ?? row.run_id ?? row.runId),
      paramValue(item.field_node_id ?? row.node_id ?? row.nodeId),
      paramValue(item.field_session_id ?? row.session_id ?? row.sessionId),
      paramValue(item.field_cache_key ?? row.cache_key ?? row.cacheKey),
      paramValue(item.field_provider ?? row.provider),
      paramValue(item.field_alias ?? row.alias),
      paramValue(item.field_slug ?? row.slug),
      paramValue(item.field_status ?? row.status),
      JSON.stringify(row),
      String(row.updated_at ?? row.updatedAt ?? new Date().toISOString()),
      paramValue(row.expires_at ?? row.expiresAt),
    );
  }

  const sql =
    'INSERT INTO atax_state_records(' +
    'table_name,record_key,owner_subject,field_id,field_workflow_id,field_run_id,' +
    'field_node_id,field_session_id,field_session_hash,field_cache_key,field_provider,field_alias,' +
    'field_slug,field_status,row_json,updated_at,expires_at' +
    ') VALUES ' +
    valuesSql.join(',') +
    ' ON CONFLICT(table_name,record_key) DO UPDATE SET ' +
    'owner_subject=excluded.owner_subject,' +
    'field_id=excluded.field_id,' +
    'field_workflow_id=excluded.field_workflow_id,' +
    'field_run_id=excluded.field_run_id,' +
    'field_node_id=excluded.field_node_id,' +
    'field_session_id=excluded.field_session_id,' +
    'field_cache_key=excluded.field_cache_key,' +
    'field_provider=excluded.field_provider,' +
    'field_alias=excluded.field_alias,' +
    'field_slug=excluded.field_slug,' +
    'field_status=excluded.field_status,' +
    'row_json=excluded.row_json,' +
    'updated_at=excluded.updated_at,' +
    'expires_at=excluded.expires_at';

  return { sql, params: flat };
}

async function main() {
  await applySchema();

  const stream = fs.createReadStream(input, 'utf8');
  const rl = readline.createInterface({ input: stream, crlfDelay: Infinity });

  let batch = [];
  const counts = new Map();
  let rowsSeen = 0;
  let manifest = null;

  async function flush() {
    if (!batch.length) return;
    const { sql, params } = rowsToSql(batch);
    await d1Query(sql, params);
    for (const item of batch) {
      const table = canonicalTable(item.table);
      counts.set(table, (counts.get(table) || 0) + 1);
      rowsSeen += 1;
    }
    batch = [];
    if (rowsSeen % 500 === 0) process.stderr.write('imported ' + rowsSeen + ' rows\n');
  }

  try {
    for await (const line of rl) {
      if (!line.trim()) continue;
      const item = JSON.parse(line);
      if (item.kind === 'manifest') {
        manifest = item;
        continue;
      }
      if (item.kind !== 'row') continue;
      batch.push(item);
      if (batch.length >= BATCH_SIZE) await flush();
    }
    await flush();
  } finally {
    stream.destroy();
  }

  await d1Query(
    'DELETE FROM atax_state_table_meta WHERE table_name NOT IN (' +
    Array.from(counts.keys()).map(() => '?').join(',') +
    ')',
    Array.from(counts.keys()),
  ).catch(() => undefined);

  for (const [table, count] of counts) {
    await d1Query(
      'INSERT INTO atax_state_table_meta(table_name,primary_keys_json,source_schema,row_count_at_export,exported_at) ' +
      'VALUES(?,?,?,?,?) ON CONFLICT(table_name) DO UPDATE SET ' +
      'row_count_at_export=excluded.row_count_at_export,exported_at=excluded.exported_at',
      [table, '[]', table.includes('.') ? table.split('.')[0] : 'public', count, manifest?.exportedAt || new Date().toISOString()],
    );
  }

  const verification = await d1Query(
    'SELECT table_name,COUNT(*) AS row_count FROM atax_state_records GROUP BY table_name ORDER BY table_name',
    [],
  );
  console.log(JSON.stringify({ rowsSeen, importedTables: counts.size, verification }, null, 2));
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
