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

const TABLES = [
  'public.universes',
  'public.visions',
  'public.systems',
  'public.system_memories',
  'public.system_functions',
  'public.system_function_systems',
  'public.system_relationships',
  'public.system_wormholes',
  'public.system_constraints',
  'public.constraint_observations',
  'public.system_improvement_cycles',
  'public.system_improvement_candidates',
  'public.system_github_repositories',
  'public.vision_repositories',
  'public.goal_dependencies',
  'public.goals',
  'public.goal_versions',
  'public.goal_events',
  'public.goal_iterations',
  'public.tasks',
  'public.task_events',
  'public.task_dependencies',
  'public.task_iterations',
  'public.work_nodes',
  'public.work_requests',
  'public.task_ledger_admin_events',
  'public.vision_ledger_admin_events',
  'public.goal_ledger_admin_events',
  'public.completion_predicates',
  'public.predicate_executions',
  'public.checkpoint_blockers',
  'public.checkpoint_blocker_occurrences',
  'public.semantic_index',
  'public.semantic_bootstrap_runs',
  'public.work_modalities',
  'public.system_wormholes',
  'public.socket_invocations',
  'public.socket_task_budgets',
  'public.socket_usage_events',
  'public.socket_overflow_reports',
  'public.socket_atomizations',
  'public.socket_atomization_children',
  'public.socket_atomization_edges',
  'public.socket_child_claim_grants',
  'public.socket_child_verification_grants',
  'public.socket_parent_finalization_grants',
  'public.socket_dispatch_allowed_targets',
  'public.socket_dispatch_requests',
  'public.socket_dispatch_cleanup_journal',
  'public.socket_dispatch_outbox',
  'public.socket_dispatch_config',
  'public.socket_gateway_capabilities',
  'public.socket_gateway_workflows',
  'public.socket_output_submissions',
  'public.socket_task_budgets',
  'public.atax_repository_write_claims',
  'public.repository_write_leases',
  'public.typed_task_executions',
  'public.typed_execution_outbox',
  'public.atax_github_dispatch_config',
  'public.atax_work_sockets',
  'public.atax_work_socket_handoffs',
  'public.atax_work_socket_agent_journal',
  'public.atax_work_socket_agent_budgets',
  'public.atax_work_socket_handoffs',
  'public.atax_agent_instances',
  'public.atax_agent_daily_quota',
  'public.atax_workers',
  'public.atax_work_triggers',
  'public.atax_work_trigger_attempts',
  'public.atax_inference_capacity',
  'public.atax_inference_usage_events',
  'public.atax_model_routing_evidence',
  'public.atax_inference_sync_lease',
  'public.atax_intelligence_models',
  'public.atax_decomposition_flows',
  'public.atax_action_context_records',
  'public.atax_context_retrieval_cache',
  'public.atax_local_workers',
  'public.atax_local_worker_jobs',
  'public.atax_local_worker_tokens',
  'public.atax_worker_enrollments',
  'public.atax_remote_configs',
  'public.atax_remote_config_revisions',
  'public.atax_remote_effective_states',
  'public.atax_remote_app_instances',
  'public.atax_remote_endpoints',
  'public.atax_remote_audit_logs',
  'public.atax_remote_messages',
  'public.atax_remote_android_commands',
  'public.atax_remote_android_capabilities',
  'public.atax_remote_chat_groups',
  'public.atax_remote_releases',
  'public.atax_remote_update_events',
  'public.ataverse_remote_approvals',
  'public.delegated_execution_grants',
  'public.delegated_execution_audit_events',
  'public.agora_approval_requests',
  'public.ferna_furnaces',
  'public.ferna_shards',
  'public.terra_burrows',
  'public.terra_shards',
  'public.terra_burrow_capabilities',
  'public.capabilities',
  'public.capability_skills',
  'public.capability_endpoints',
  'public.capability_mcp_servers',
  'public.capability_mcp_tools',
  'public.capability_mcp_exports',
  'public.capability_services',
  'public.service_account_links',
  'public.target_environments',
  'public.capability_scripts',
  'public.capability_repositories',
  'public.repository_source_assets',
  'public.repository_operations',
  'public.capability_workflows',
  'public.capability_artifacts',
  'public.code_execution_records',
  'public.capability_usage_snapshots',
  'public.capability_workflow_runs',
  'public.capability_workflow_checkpoints',
  'public.atax_capability_workflows',
  'public.atax_workflow_dependencies',
  'public.workflow_node_dispatches',
  'public.workflow_event_outbox',
  'public.browser_sessions',
  'public.browser_interventions',
  'public.browser_session_events',
  'public.atax_remote_worker_jobs',
  'public.domain_tags',
  'public.entity_domain_tags',
  'public.entity_domain_coordinates',
  'public.skills',
  'public.skill_categories',
  'public.skill_sources',
  'public.skill_tools',
  'public.skill_capabilities',
  'public.skill_versions',
  'public.skill_capability_links',
  'public.skill_dependencies',
  'public.skill_tool_links',
  'public.skill_resources',
  'public.skill_triggers',
  'public.skill_assets',
  'public.hydra_drives',
  'public.hydra_layouts',
  'public.hydra_shards',
  'public.hydra_folders',
  'public.hydra_assets',
  'public.hydra_replications',
  'public.hydra_tombstones',
  'public.hydra_sync_runs',
  'public.hydra_shard_links',
  'public.hydra_lanes',
  'public.hydra_routing_policies',
  'public.hydra_asset_lane_placements',
  'public.hydra_onboarding_events',
  'public.hydra_provider_resources',
  'public.hydra_inventory_cursors',
  'public.hydra_intra_drive_policies',
  'public.hydra_intra_drive_placements',
  'public.hydra_scheduler_checkpoints',
  'atax_private.provider_accounts',
  'atax_private.provider_credential_audit',
  'atax_private.instance_auth',
  'atax_private.instance_sessions',
  'atax_private.mcp_server_settings',
  'atax_private.mcp_preemptive_guidance',
  'atax_private.mcp_working_brain_sessions',
  'atax_private.account_groups',
  'atax_private.provider_credentials',
  'atax_private.provider_service_connections',
  'atax_private.fmrl_pools',
  'atax_private.fmrl_runs',
  'atax_private.repo_backup_policies',
].filter((table, index, list) => index < MAX_TABLES && list.indexOf(table) === index);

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
  const url = base + '/rest/v1/' + table + '?select=*' + query;
  const response = await fetch(url, {
    headers: {
      apikey: key,
      Authorization: 'Bearer ' + key,
      Accept: 'application/json',
    },
  });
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

  const manifest = {
    kind: 'manifest',
    version: 1,
    exportedAt: new Date().toISOString(),
    supabaseProject: env('ATAX_SUPABASE_PROJECT_ID') || null,
    tableCount: TABLES.length,
    compactRowThresholdBytes: COMPACT_ROW_BYTES,
    hydraRequiredForOversizedRows: true,
    includesProviderSecrets: false,
    tables: TABLES,
  };
  const file = await fs.open(output, 'w');
  await file.write(JSON.stringify(manifest) + '\n');

  const counts = {};
  let totalRows = 0;
  try {
    for (const table of TABLES) {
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
