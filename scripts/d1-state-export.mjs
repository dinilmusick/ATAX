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

const ATAX_PRIVATE_TABLES = [
  'provider_accounts',
  'provider_credential_audit',
  'instance_auth',
  'instance_sessions',
  'mcp_server_settings',
  'mcp_preemptive_guidance',
  'mcp_working_brain_sessions',
  'account_groups',
  'provider_service_connections',
  'fmrl_pools',
  'fmrl_runs',
  'repo_backup_policies',
];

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
    .filter((p) => /^\/[^/]+$/.test(p))
    .map((p) => p.slice(1))
    .filter((name) => name && !name.startsWith('rpc/') && !EXCLUDED_TABLES.has(name))
    .filter((name) => /^([A-Za-z0-9_]+\.)?[A-Za-z0-9_]+$/.test(name))
    .filter((name) => {
      const schema = name.includes('.') ? name.split('.')[0] : 'public';
      return schema === 'public' || schema === 'atax_private';
    });
  for (const table of ATAX_PRIVATE_TABLES) {
    tables.push('atax_private.' + table);
  }
  return [...new Set(tables)].sort().slice(0, MAX_TABLES);
}

function env(name, fallback = '') {
  return String(process.env[name] ?? fallback).trim();
}

function sha256(value) {
  return crypto.createHash('sha256').update(value).digest('hex');
}

function stableKey(row) {
  for (const keys of [
    ['id'],
    ['request_id'],
    ['session_id', 'owner_subject'],
    ['owner_subject', 'provider', 'alias'],
    ['workflow_id', 'run_id', 'node_id', 'phase'],
    ['workflow_id', 'run_id'],
    ['slug'],
  ]) {
    const values = keys.map((key) => row?.[key]);
    if (values.every((value) => value !== undefined && value !== null && value !== '')) {
      return values.map((value) => String(value)).join('|');
    }
  }
  return sha256(JSON.stringify(row));
}

function indexFields(row) {
  return {
    field_id: row?.id == null ? null : String(row.id),
    field_workflow_id: row?.workflow_id == null ? (row?.workflowId == null ? null : String(row.workflowId)) : String(row.workflow_id),
    field_run_id: row?.run_id == null ? (row?.runId == null ? null : String(row.runId)) : String(row.run_id),
    field_node_id: row?.node_id == null ? (row?.nodeId == null ? null : String(row.nodeId)) : String(row.node_id),
    field_session_id: row?.session_id == null ? (row?.sessionId == null ? null : String(row.sessionId)) : String(row.session_id),
    field_cache_key: row?.cache_key == null ? null : String(row.cache_key),
    field_provider: row?.provider == null ? null : String(row.provider),
    field_alias: row?.alias == null ? null : String(row.alias),
    field_slug: row?.slug == null ? null : String(row.slug),
    field_status: row?.status == null ? null : String(row.status),
  };
}

async function supabaseGet(table, query = '') {
  const base = env('ATAX_SUPABASE_URL').replace(/\/+$/, '');
  const key = env('ATAX_SUPABASE_SECRET_KEY');
  if (!base || !key) throw new Error('ATAX_SUPABASE_URL and ATAX_SUPABASE_SECRET_KEY are required');
  const qualified = String(table);
  const schema = qualified.includes('.') ? qualified.split('.')[0] : 'public';
  const relation = qualified.includes('.') ? qualified.slice(qualified.indexOf('.') + 1) : qualified;
  const url = base + '/rest/v1/' + encodeURIComponent(relation) + '?select=*' + query;
  const headers = {
    apikey: key,
    Authorization: 'Bearer ' + key,
    Accept: 'application/json',
  };
  if (schema !== 'public') headers['Accept-Profile'] = schema;
  const response = await fetch(url, { headers });
  if (!response.ok) {
    throw new Error('Supabase export failed for ' + table + ' (HTTP ' + response.status + ')');
  }
  const data = await response.json();
  if (!Array.isArray(data)) throw new Error('Unexpected Supabase response for ' + table);
  return data;
}

async function writeHydra(table, key, text) {
  const hydraUrl = env('ATAX_HYDRA_URL').replace(/\/+$/, '');
  if (!hydraUrl) {
    throw new Error(
      'Large record requires Hydra but ATAX_HYDRA_URL is not configured: ' + table + '/' + key,
    );
  }
  const logicalPath = '_migrations/d1/' + table.replaceAll('.', '/') + '/' + encodeURIComponent(key) + '.json';
  const body = {
    logicalPath,
    mimeType: 'application/json',
    contentBase64: Buffer.from(text, 'utf8').toString('base64'),
    metadata: {
      source: 'supabase-d1-migration',
      sourceTable: table,
      sourceRecordKey: key,
      ownerSubject: env('ATAX_OWNER_SUBJECT') || null,
    },
  };
  const headers = {
    'content-type': 'application/json',
  };
  const auth = env('ATAX_HYDRA_AUTHORIZATION');
  if (auth) headers.authorization = auth;
  const response = await fetch(hydraUrl + '/api/hydra/assets', {
    method: 'POST',
    headers,
    body: JSON.stringify(body),
  });
  if (!response.ok) {
    throw new Error('Hydra migration write failed for ' + table + '/' + key + ' (HTTP ' + response.status + ')');
  }
  const result = await response.json();
  const ref = result?.asset?.assetId || result?.asset?.asset_id || result?.assetId || result?.hydra_ref;
  if (!ref) throw new Error('Hydra write did not return a durable asset reference for ' + table + '/' + key);
  return {
    hydra_ref: String(ref),
    hydra_size: Buffer.byteLength(text),
    hydra_sha256: sha256(text),
    hydra_media_type: 'application/json',
  };
}

function compactRow(row, hydraRef) {
  if (!hydraRef) return row;
  const keep = {};
  for (const key of [
    'id',
    'owner_subject',
    'owner_user_id',
    'provider',
    'alias',
    'provider_account_id',
    'workflow_id',
    'run_id',
    'node_id',
    'phase',
    'session_id',
    'cache_key',
    'slug',
    'status',
    'enabled',
    'created_at',
    'updated_at',
    'expires_at',
    'started_at',
    'completed_at',
    'kind',
    'type',
    'category',
  ]) {
    if (row?.[key] !== undefined) keep[key] = row[key];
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
    tableCount: tables.length,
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
