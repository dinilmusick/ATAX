/**
 * Canonical ATAX D1 transport.
 *
 * This module is deliberately storage-provider agnostic:
 * - D1 stores compact JSON metadata/state rows.
 * - Large payloads must be represented by Hydra references before persistence.
 * - No Cloudflare R2 binding, SDK, URL, or API is used here.
 */
import { createLedgerDb, CONTROL_PLANE_RPC_ALLOWLIST, CANONICAL_RPC_ALLOWLIST } from './data-api-ledger.mjs';

const MAX_COMPACT_BYTES = 128 * 1024;
const MAX_QUERY_ROWS = 250;
const TABLE_RE = /^[A-Za-z0-9_.-]{1,128}$/;
const FIELD_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;

function json(value, status = 200, headers = {}) {
  return new Response(JSON.stringify(value), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', ...headers },
  });
}

function textResponse(value, status = 200) {
  return new Response(String(value ?? ''), { status });
}

function parseJson(text, fallback = null) {
  try {
    return JSON.parse(String(text));
  } catch {
    return fallback;
  }
}

function byteLength(value) {
  return new TextEncoder().encode(String(value)).byteLength;
}

function ownerOf(row) {
  if (!row || typeof row !== 'object') return null;
  for (const key of [
    'owner_subject',
    'ownerSubject',
    'owner_user_id',
    'ownerUserId',
    'subject',
    'agent_id',
    'agentId',
  ]) {
    if (typeof row[key] === 'string' && row[key].trim()) return row[key].trim();
  }
  return null;
}

function timestampOf(row) {
  if (!row || typeof row !== 'object') return new Date().toISOString();
  for (const key of [
    'updated_at',
    'updatedAt',
    'created_at',
    'createdAt',
    'recorded_at',
    'recordedAt',
  ]) {
    if (typeof row[key] === 'string' && row[key].trim()) return row[key];
  }
  return new Date().toISOString();
}

function expiresOf(row) {
  if (!row || typeof row !== 'object') return null;
  for (const key of [
    'expires_at',
    'expiresAt',
    'deadline_at',
    'deadlineAt',
    'lease_expires_at',
    'leaseExpiresAt',
  ]) {
    if (typeof row[key] === 'string' && row[key].trim()) return row[key];
  }
  return null;
}

function stableRecordKey(row, keys = []) {
  const valid = Array.isArray(keys) ? keys.filter((k) => FIELD_RE.test(String(k))) : [];
  if (valid.length > 0) {
    const values = valid.map((k) => row?.[k]);
    if (values.every((v) => v !== undefined && v !== null && v !== '')) {
      return values
        .map((v) => typeof v === 'string' ? v : JSON.stringify(v))
        .join('|');
    }
  }
  for (const key of [
    'id',
    'request_id',
    'requestId',
    'slug',
    'goal_key',
    'task_key',
    'system_key',
    'vision_key',
    'alias',
    'session_id',
    'cache_key',
    'action_id',
  ]) {
    if (row?.[key] !== undefined && row?.[key] !== null && row?.[key] !== '') {
      return String(row[key]);
    }
  }
  return crypto.randomUUID();
}

function snakeToCamel(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return value;
  const out = {};
  for (const [key, item] of Object.entries(value)) {
    out[key.replace(/_([a-z])/g, (_m, c) => c.toUpperCase())] = item;
  }
  return out;
}

function camelToSnake(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return value;
  const out = {};
  for (const [key, item] of Object.entries(value)) {
    out[key.replace(/[A-Z]/g, (c) => '_' + c.toLowerCase())] = item;
  }
  return out;
}

function canonicalTable(path) {
  const raw = String(path || '').replace(/^\\/+/, '').split('?')[0].trim();
  if (!raw || raw.includes('..') || !TABLE_RE.test(raw)) {
    throw new Error('Invalid canonical table path');
  }
  if (raw.startsWith('public.')) return raw.slice(7);
  return raw;
}

function parseSelect(query) {
  const raw = String(query.get('select') || '*').trim();
  if (!raw || raw === '*') return ['*'];
  const fields = raw.split(',').map((x) => x.trim()).filter(Boolean);
  if (!fields.every((x) => FIELD_RE.test(x))) throw new Error('Invalid select field');
  return fields;
}

function parseFilter(key, raw) {
  if (!FIELD_RE.test(key) || ['select', 'order', 'limit', 'offset', 'on_conflict'].includes(key)) {
    return null;
  }
  const value = String(raw ?? '');
  const match = /^(eq|neq|gte|gt|lte|lt|like|ilike|is|in)\\.(.*)$/.exec(value);
  if (!match) return null;
  return { field: key, op: match[1], value: match[2] };
}

function valueForRow(row, field) {
  return row?.[field];
}

function compare(left, right, op) {
  if (op === 'eq') return String(left ?? '') === String(right ?? '');
  if (op === 'neq') return String(left ?? '') !== String(right ?? '');
  const leftNum = Number(left);
  const rightNum = Number(right);
  const numeric = Number.isFinite(leftNum) && Number.isFinite(rightNum);
  const a = numeric ? leftNum : String(left ?? '');
  const b = numeric ? rightNum : String(right ?? '');
  if (op === 'gte') return a >= b;
  if (op === 'gt') return a > b;
  if (op === 'lte') return a <= b;
  if (op === 'lt') return a < b;
  if (op === 'like') return String(a).includes(String(b).replace(/%/g, ''));
  if (op === 'ilike') return String(a).toLowerCase().includes(String(b).replace(/%/g, '').toLowerCase());
  if (op === 'is') {
    if (b === 'null') return left === null || left === undefined;
    if (b === 'true') return left === true;
    if (b === 'false') return left === false;
  }
  if (op === 'in') {
    const list = String(b).replace(/^\\(/, '').replace(/\\)$/, '').split(',').map((x) => decodeURIComponent(x));
    return list.includes(String(left ?? ''));
  }
  return false;
}

function matches(row, filters) {
  return filters.every((f) => compare(valueForRow(row, f.field), decodeURIComponent(f.value), f.op));
}

function project(row, select) {
  if (select.length === 1 && select[0] === '*') return row;
  const out = {};
  for (const field of select) out[field] = row?.[field] ?? null;
  return out;
}

function normalizeWorkflow(row) {
  if (!row) return null;
  return {
    ...snakeToCamel(row),
    ownerId: row.owner_subject ?? row.ownerId ?? null,
    workflowId: row.workflow_id ?? row.workflowId ?? row.id ?? null,
    workflowRevision: row.workflow_revision ?? row.workflowRevision ?? row.revision ?? 1,
    nodeSummaries: row.node_summaries ?? row.nodeSummaries ?? [],
    finalOutputSummary: row.final_output_summary ?? row.finalOutputSummary ?? null,
    failure: row.failure ?? null,
    durationMs: row.duration_ms ?? row.durationMs ?? 0,
    startedAt: row.started_at ?? row.startedAt ?? null,
    updatedAt: row.updated_at ?? row.updatedAt ?? null,
    completedAt: row.completed_at ?? row.completedAt ?? null,
    definitionSnapshot: row.definition_snapshot ?? row.definitionSnapshot ?? null,
  };
}

async function sha256Hex(value) {
  const bytes = new TextEncoder().encode(String(value ?? ''));
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest)).map((b) => b.toString(16).padStart(2, '0')).join('');
}

function providerSecretName(account) {
  const provider = String(account?.provider || '')
    .replace(/[^A-Za-z0-9]/g, '_')
    .toUpperCase();
  const alias = String(account?.alias || '')
    .replace(/[^A-Za-z0-9_]/g, '_')
    .toUpperCase();
  return 'ATAX_PROVIDER_SECRET_' + provider + '_' + alias;
}

function accountConfig(row, env) {
  const secret = providerSecretName(row);
  const token = typeof env?.[secret] === 'string' ? env[secret] : null;
  return {
    provider: row.provider,
    alias: row.alias,
    accountId: row.provider_account_id ?? row.accountId ?? null,
    enabled: row.enabled !== false,
    metadata: row.metadata || {},
    policyConstraints: row.policy_constraints || row.policyConstraints || {},
    token,
  };
}

export function createD1Fetch(database, env = {}) {
  if (!database || typeof database.prepare !== 'function') {
    throw new Error('ATAX_DB D1 binding is unavailable');
  }

  async function all(sql, params = []) {
    return database.prepare(sql).bind(...params).all();
  }

  async function first(sql, params = []) {
    return database.prepare(sql).bind(...params).first();
  }

  async function run(sql, params = []) {
    return database.prepare(sql).bind(...params).run();
  }

  async function selectRows(table, query) {
    const params = [table];
    const filters = [];
    for (const [key, raw] of query.entries()) {
      const f = parseFilter(key, raw);
      if (f) filters.push(f);
    }
    const sqlParams = [table];
    const where = ['table_name = ?'];
    const indexedFields = new Map([
      ['id', 'field_id'],
      ['workflow_id', 'field_workflow_id'],
      ['run_id', 'field_run_id'],
      ['node_id', 'field_node_id'],
      ['session_id', 'field_session_id'],
      ['cache_key', 'field_cache_key'],
      ['provider', 'field_provider'],
      ['alias', 'field_alias'],
      ['slug', 'field_slug'],
      ['status', 'field_status'],
    ]);
    for (const filter of filters) {
      if (filter.op === 'eq' && indexedFields.has(filter.field)) {
        where.push(indexedFields.get(filter.field) + ' = ?');
        sqlParams.push(decodeURIComponent(filter.value));
      }
    }
    const results = await all(
      'SELECT row_json FROM atax_state_records WHERE ' + where.join(' AND ') + ' ORDER BY updated_at DESC LIMIT ? OFFSET ?',
      [...sqlParams, MAX_QUERY_ROWS, 0],
    );
    let rows = results.results.map((r) => parseJson(r.row_json, {})).filter((row) => matches(row, filters));
    const order = query.get('order');
    if (order) {
      const parts = String(order).split('.');
      const field = FIELD_RE.test(parts[0] || '') ? parts[0] : 'updated_at';
      const desc = String(parts[1] || '').toLowerCase() !== 'asc';
      rows.sort((a, b) => {
        const av = a?.[field];
        const bv = b?.[field];
        const cmp = String(av ?? '').localeCompare(String(bv ?? ''));
        return desc ? -cmp : cmp;
      });
    }
    const offset = Math.max(0, Math.min(Number(query.get('offset') || 0), 100000));
    const limit = Math.max(1, Math.min(Number(query.get('limit') || 50), MAX_QUERY_ROWS));
    rows = rows.slice(offset, offset + limit);
    return rows.map((row) => project(row, parseSelect(query)));
  }

  async function upsert(table, row, keys = []) {
    const payload = JSON.stringify(row ?? {});
    if (byteLength(payload) > MAX_COMPACT_BYTES) {
      return json({
        code: 'PAYLOAD_REQUIRES_HYDRA',
        message: 'Compact D1 records may not exceed 128 KiB; store the large payload in Hydra and persist only hydra_ref metadata.',
      }, 413);
    }
    const recordKey = stableRecordKey(row, keys);
    const fieldValues = [
      row?.id ?? null,
      row?.workflow_id ?? row?.workflowId ?? null,
      row?.run_id ?? row?.runId ?? null,
      row?.node_id ?? row?.nodeId ?? null,
      row?.session_id ?? row?.sessionId ?? null,
      row?.session_hash ?? row?.sessionHash ?? null,
      row?.cache_key ?? row?.cacheKey ?? null,
      row?.provider ?? null,
      row?.alias ?? null,
      row?.slug ?? null,
      row?.status ?? null,
    ].map((value) => value === null || value === undefined ? null : String(value));
    await run(
      'INSERT INTO atax_state_records(table_name,record_key,owner_subject,field_id,field_workflow_id,field_run_id,field_node_id,field_session_id,field_session_hash,field_cache_key,field_provider,field_alias,field_slug,field_status,row_json,updated_at,expires_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?) ' +
      'ON CONFLICT(table_name,record_key) DO UPDATE SET owner_subject=excluded.owner_subject,field_id=excluded.field_id,field_workflow_id=excluded.field_workflow_id,field_run_id=excluded.field_run_id,field_node_id=excluded.field_node_id,field_session_id=excluded.field_session_id,field_session_hash=excluded.field_session_hash,field_cache_key=excluded.field_cache_key,field_provider=excluded.field_provider,field_alias=excluded.field_alias,field_slug=excluded.field_slug,field_status=excluded.field_status,row_json=excluded.row_json,updated_at=excluded.updated_at,expires_at=excluded.expires_at',
      [table, recordKey, ownerOf(row), ...fieldValues, payload, timestampOf(row), expiresOf(row)],
    );
    return row;
  }

  async function deleteRows(table, filters) {
    const result = await all(
      'SELECT record_key,row_json FROM atax_state_records WHERE table_name = ?',
      [table],
    );
    const matching = result.results
      .map((r) => ({ ...r, row: parseJson(r.row_json, {}) }))
      .filter((r) => matches(r.row, filters));
    for (const item of matching) {
      await run(
        'DELETE FROM atax_state_records WHERE table_name = ? AND record_key = ?',
        [table, item.record_key],
      );
    }
    return matching.map((x) => x.row);
  }

  async function rpc(name, params = {}) {
    const p = params || {};

    if (name === 'atax_mcp_runtime_config_v1') {
      const settings = await first(
        'SELECT row_json FROM atax_state_records WHERE table_name = ? ORDER BY updated_at DESC LIMIT 1',
        ['atax_private.mcp_server_settings'],
      );
      const settingRow = settings ? parseJson(settings.row_json, {}) : {};
      const accountsResult = await all(
        'SELECT row_json FROM atax_state_records WHERE table_name = ? ORDER BY updated_at DESC LIMIT 100',
        ['atax_private.provider_accounts'],
      );
      const accounts = accountsResult.results.map((r) => accountConfig(parseJson(r.row_json, {}), env));
      return { settings: settingRow.settings || {}, accounts };
    }

    if (name === 'atax_mcp_socket_config_v1') {
      const base = await rpc('atax_mcp_runtime_config_v1', p);
      return Object.fromEntries(Object.entries(base.settings || {}).filter(([key]) => String(key).startsWith('SOCKET_')));
    }

    if (name === 'atax_mcp_verify_instance_passkey_v1') {
      const row = await first(
        'SELECT row_json FROM atax_state_records WHERE table_name = ? AND record_key = ? LIMIT 1',
        ['atax_private.instance_auth', 'true'],
      );
      if (!row) return { ok: false, reason: 'unconfigured' };
      const parsed = parseJson(row.row_json, {});
      if (!parsed.passkey_sha256) return { ok: false, reason: 'reconfigure_required' };
      const candidate = await sha256Hex(p.passkey_in || '');
      if (candidate !== String(parsed.passkey_sha256)) {
        const failed = Number(parsed.failed_attempts || 0) + 1;
        const lockedUntil = failed >= 5 ? new Date(Date.now() + 15 * 60 * 1000).toISOString() : null;
        await upsert('atax_private.instance_auth', {
          ...parsed,
          id: true,
          failed_attempts: failed,
          locked_until: lockedUntil,
          updated_at: new Date().toISOString(),
        }, ['id']);
        return { ok: false, reason: lockedUntil ? 'locked' : 'invalid' };
      }
      await upsert('atax_private.instance_auth', {
        ...parsed,
        id: true,
        failed_attempts: 0,
        locked_until: null,
        last_success_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      }, ['id']);
      return { ok: true, reason: null };
    }

    if (name === 'atax_mcp_create_instance_session_v1') {
      const hash = String(p.session_hash_in || '');
      const expires = new Date(String(p.expires_at_in || ''));
      if (!/^[0-9a-f]{64}$/.test(hash) || !Number.isFinite(expires.getTime()) || expires.getTime() <= Date.now() || expires.getTime() > Date.now() + 2 * 60 * 60 * 1000) {
        throw new Error('Invalid instance session');
      }
      await run(
        'DELETE FROM atax_state_records WHERE table_name = ? AND (expires_at IS NOT NULL AND expires_at <= ?)',
        ['atax_private.instance_sessions', new Date().toISOString()],
      );
      const row = {
        id: crypto.randomUUID(),
        session_hash: hash,
        expires_at: expires.toISOString(),
        revoked_at: null,
        last_seen_at: new Date().toISOString(),
        created_at: new Date().toISOString(),
      };
      await upsert('atax_private.instance_sessions', row, ['id']);
      return null;
    }

    if (name === 'atax_mcp_validate_instance_session_v1') {
      const hash = String(p.session_hash_in || '');
      if (!/^[0-9a-f]{64}$/.test(hash)) return false;
      const rows = await selectRows('atax_private.instance_sessions', new URLSearchParams(
        'session_hash=eq.' + encodeURIComponent(hash) + '&limit=1',
      ));
      const row = rows[0] || null;
      if (!row || row.revoked_at || !row.expires_at || Date.parse(row.expires_at) <= Date.now()) return false;
      await upsert('atax_private.instance_sessions', {
        ...row,
        last_seen_at: new Date().toISOString(),
      }, ['id']);
      return true;
    }

    if (name === 'atax_mcp_revoke_instance_session_v1') {
      const hash = String(p.session_hash_in || '');
      if (!/^[0-9a-f]{64}$/.test(hash)) return null;
      const rows = await selectRows('atax_private.instance_sessions', new URLSearchParams(
        'session_hash=eq.' + encodeURIComponent(hash) + '&limit=1',
      ));
      if (rows[0]) {
        await upsert('atax_private.instance_sessions', {
          ...rows[0],
          revoked_at: new Date().toISOString(),
        }, ['id']);
      }
      return null;
    }

    if (name === 'atax_mcp_instance_owner_subject_v1') {
      const row = await first(
        'SELECT row_json FROM atax_state_records WHERE table_name = ? ORDER BY updated_at DESC LIMIT 1',
        ['atax_private.instance_auth'],
      );
      const parsed = row ? parseJson(row.row_json, {}) : {};
      return String(parsed.owner_subject || parsed.ownerSubject || env.MCP_OWNER_SUBJECT || 'atax-operator');
    }

    if (name === 'atax_mcp_instance_auth_status_v1') {
      const row = await first(
        'SELECT row_json FROM atax_state_records WHERE table_name = ? AND record_key = ? LIMIT 1',
        ['atax_private.instance_auth', 'true'],
      );
      const parsed = row ? parseJson(row.row_json, {}) : {};
      return {
        passkeyConfigured: Boolean(row),
        passkeyMigrationRequired: Boolean(row) && !parsed.passkey_sha256,
      };
    }

    if (name === 'atax_mcp_workflow_record_upsert_v1' || name === 'atax_mcp_workflow_upsert_v1') {
      const row = camelToSnake(p.payload || {});
      row.owner_subject = row.owner_subject || p.owner_subject_in || null;
      if (!row.id) row.id = crypto.randomUUID();
      await upsert('atax_capability_workflows', row, ['id']);
      return row;
    }

    if (name === 'atax_mcp_workflow_record_get_v1') {
      const rows = await selectRows('atax_capability_workflows', new URLSearchParams(
        'id=eq.' + encodeURIComponent(p.workflow_id_in || '') +
        '&owner_subject=eq.' + encodeURIComponent(p.owner_subject_in || ''),
      ));
      return normalizeWorkflow(rows[0] || null);
    }

    if (name === 'atax_mcp_workflow_history_list_v1') {
      const rows = await selectRows('atax_capability_workflows', new URLSearchParams(
        'owner_subject=eq.' + encodeURIComponent(p.owner_subject_in || '') +
        '&limit=' + encodeURIComponent(Math.min(Number(p.limit_in || 50), 100)),
      ));
      return rows.map(normalizeWorkflow);
    }

    if (name === 'atax_mcp_workflow_run_record_v1') {
      const row = camelToSnake(p.payload || {});
      row.owner_subject = row.owner_subject || p.owner_subject_in || null;
      if (!row.id) row.id = crypto.randomUUID();
      await upsert('capability_workflow_runs', row, ['id']);
      return normalizeWorkflow(row);
    }

    if (name === 'atax_mcp_workflow_runs_list_v1') {
      const filters = [];
      if (p.owner_subject_in) filters.push(['owner_subject', p.owner_subject_in]);
      if (p.workflow_id_in) filters.push(['workflow_id', p.workflow_id_in]);
      const result = await all(
        'SELECT row_json FROM atax_state_records WHERE table_name = ? ORDER BY updated_at DESC LIMIT 100',
        ['capability_workflow_runs'],
      );
      let rows = result.results.map((r) => parseJson(r.row_json, {}));
      rows = rows.filter((row) => filters.every(([key, value]) => String(row?.[key] || '') === String(value)));
      return rows.slice(0, Math.min(Number(p.limit_in || 50), 100)).map(normalizeWorkflow);
    }

    if (name === 'atax_mcp_workflow_checkpoint_put_v1') {
      const row = camelToSnake(p.payload || {});
      row.owner_subject = row.owner_subject || p.owner_subject_in || null;
      const payloadBytes = byteLength(JSON.stringify(row.payload ?? {}));
      if (payloadBytes > MAX_COMPACT_BYTES) {
        throw new Error('PAYLOAD_REQUIRES_HYDRA');
      }
      if (!row.id) row.id = crypto.randomUUID();
      await upsert('capability_workflow_checkpoints', row, ['id']);
      return p.payload || row;
    }

    if (name === 'atax_mcp_workflow_checkpoint_get_v1') {
      const query = new URLSearchParams();
      if (p.owner_subject_in) query.set('owner_subject', 'eq.' + p.owner_subject_in);
      if (p.workflow_id_in) query.set('workflow_id', 'eq.' + p.workflow_id_in);
      if (p.run_id_in) query.set('run_id', 'eq.' + p.run_id_in);
      if (p.node_id_in) query.set('node_id', 'eq.' + p.node_id_in);
      if (p.phase_in) query.set('phase', 'eq.' + p.phase_in);
      const rows = await selectRows('capability_workflow_checkpoints', query);
      return rows[0] ? snakeToCamel(rows[0]) : null;
    }

    if (name === 'atax_mcp_workflow_cleanup_expired_v1') {
      const result = await all(
        'SELECT record_key,row_json FROM atax_state_records WHERE table_name = ? LIMIT 250',
        ['atax_capability_workflows'],
      );
      let deleted = 0;
      for (const item of result.results) {
        const row = parseJson(item.row_json, {});
        if (row.expires_at && Date.parse(row.expires_at) <= Date.now() &&
            (!p.owner_subject_in || p.owner_subject_in === '*' || row.owner_subject === p.owner_subject_in)) {
          await run(
            'DELETE FROM atax_state_records WHERE table_name = ? AND record_key = ?',
            ['atax_capability_workflows', item.record_key],
          );
          deleted += 1;
        }
      }
      return { deletedWorkflows: deleted };
    }

    if (name === 'atax_mcp_context_cache_get_v1') {
      const rows = await selectRows('atax_context_retrieval_cache', new URLSearchParams(
        'owner_subject=eq.' + encodeURIComponent(p.owner_subject_in || '') +
        '&cache_key=eq.' + encodeURIComponent(p.cache_key_in || ''),
      ));
      return rows[0] || null;
    }

    if (name === 'atax_mcp_context_cache_put_v1') {
      const row = camelToSnake(p.payload || {});
      row.owner_subject = row.owner_subject || p.owner_subject_in || null;
      await upsert('atax_context_retrieval_cache', row, ['owner_subject', 'cache_key']);
      return p.payload || row;
    }

    if (name === 'atax_context_action_register_v1') {
      const row = camelToSnake(p.payload || {});
      row.owner_subject = row.owner_subject || p.owner_subject_in || null;
      await upsert('atax_action_context_records', row, ['action_id']);
      return p.payload || row;
    }

    if (name === 'atax_context_action_get_v1') {
      const rows = await selectRows('atax_action_context_records', new URLSearchParams(
        'action_id=eq.' + encodeURIComponent(p.action_id_in || ''),
      ));
      return rows[0] || null;
    }

    if (name === 'atax_mcp_capabilities_search_v1') {
      const term = String(p.query_in || '').trim().toLowerCase();
      const result = await all(
        'SELECT row_json FROM atax_state_records WHERE table_name = ? ORDER BY updated_at DESC LIMIT 100',
        ['capabilities'],
      );
      return result.results
        .map((r) => parseJson(r.row_json, {}))
        .filter((row) => !term || [
          row.slug,
          row.name,
          row.description,
        ].join(' ').toLowerCase().includes(term));
    }

    if (name === 'atax_mcp_capability_resolve_v1') {
      const key = String(p.slug_or_id_in || '');
      const result = await all(
        'SELECT row_json FROM atax_state_records WHERE table_name = ? LIMIT 100',
        ['capabilities'],
      );
      const rows = result.results.map((r) => parseJson(r.row_json, {}));
      return rows.find((row) => String(row.slug || '') === key || String(row.id || '') === key) || null;
    }

    if (name === 'atax_mcp_skills_search_v1' || name === 'atax_mcp_skills_catalog_v1') {
      const term = String(p.term_in || '').trim().toLowerCase();
      const result = await all(
        'SELECT row_json FROM atax_state_records WHERE table_name = ? ORDER BY updated_at DESC LIMIT 100',
        ['skills'],
      );
      let rows = result.results.map((r) => parseJson(r.row_json, {}));
      if (term) rows = rows.filter((row) => [row.slug, row.name, row.description].join(' ').toLowerCase().includes(term));
      return rows;
    }

    if (name === 'atax_mcp_skill_get_v1' || name === 'atax_mcp_skill_executable_spec_v1' || name === 'atax_mcp_skill_executable_spec_v2') {
      const result = await all(
        'SELECT row_json FROM atax_state_records WHERE table_name = ? ORDER BY updated_at DESC LIMIT 500',
        ['skills'],
      );
      const rows = result.results.map((r) => parseJson(r.row_json, {}));
      const target = rows.find((row) => String(row.slug || '') === String(p.slug_in || ''));
      return target || null;
    }

    if (name === 'atax_mcp_provider_summary_v1') {
      const owner = String(p.owner_subject_in || '');
      const result = await all(
        'SELECT row_json FROM atax_state_records WHERE table_name = ? ORDER BY updated_at DESC LIMIT 100',
        ['atax_private.provider_accounts'],
      );
      return result.results
        .map((r) => parseJson(r.row_json, {}))
        .filter((row) => !owner || String(row.owner_subject || '') === owner)
        .map((row) => ({
          id: row.id,
          provider: row.provider,
          alias: row.alias,
          accountId: row.provider_account_id ?? null,
          enabled: row.enabled !== false,
          metadata: row.metadata || {},
          policyConstraints: row.policy_constraints || {},
          verifiedIdentity: row.verified_identity || null,
          lastProbeOk: row.last_probe_ok ?? null,
          lastProbeStatus: row.last_probe_status ?? null,
          lastProbeSummary: row.last_probe_summary || null,
          lastProbeAt: row.last_probe_at || null,
          createdAt: row.created_at || null,
          updatedAt: row.updated_at || null,
        }));
    }

    if (name === 'atax_mcp_upsert_provider_v1' || name === 'atax_mcp_upsert_provider_v2') {
      const table = 'atax_private.provider_accounts';
      const provider = String(p.provider_in || '');
      const alias = String(p.alias_in || '');
      const owner = String(p.owner_subject_in || env.MCP_OWNER_SUBJECT || 'atax-operator');
      const existing = await selectRows(
        table,
        new URLSearchParams(
          'owner_subject=eq.' + encodeURIComponent(owner) +
          '&provider=eq.' + encodeURIComponent(provider) +
          '&alias=eq.' + encodeURIComponent(alias),
        ),
      );
      const row = {
        id: existing[0]?.id || crypto.randomUUID(),
        owner_subject: owner,
        provider,
        alias,
        provider_account_id: p.account_id_in ?? null,
        enabled: p.enabled_in !== false,
        metadata: p.metadata_in || {},
        policy_constraints: p.policy_constraints_in || {},
        updated_at: new Date().toISOString(),
      };
      await upsert(table, row, ['id']);
      return row.id;
    }

    if (name === 'atax_mcp_provider_account_set_enabled_v1') {
      const table = 'atax_private.provider_accounts';
      const rows = await selectRows(
        table,
        new URLSearchParams(
          'owner_subject=eq.' + encodeURIComponent(p.owner_subject_in || '') +
          '&provider=eq.' + encodeURIComponent(p.provider_in || '') +
          '&alias=eq.' + encodeURIComponent(p.alias_in || ''),
        ),
      );
      if (!rows[0]) return null;
      const row = { ...rows[0], enabled: Boolean(p.enabled_in), updated_at: new Date().toISOString() };
      await upsert(table, row, ['id']);
      return row;
    }

    if (name === 'atax_mcp_provider_account_delete_v1') {
      const deleted = await deleteRows('atax_private.provider_accounts', [
        { field: 'owner_subject', op: 'eq', value: String(p.owner_subject_in || '') },
        { field: 'provider', op: 'eq', value: String(p.provider_in || '') },
        { field: 'alias', op: 'eq', value: String(p.alias_in || '') },
      ]);
      return deleted.length > 0 ? deleted[0] : null;
    }

    if (name === 'atax_mcp_capability_usage_list_v1') {
      const result = await all(
        'SELECT row_json FROM atax_state_records WHERE table_name = ? ORDER BY updated_at DESC LIMIT 250',
        ['capability_usage_snapshots'],
      );
      const owner = String(p.owner_subject_in || '');
      return result.results.map((r) => parseJson(r.row_json, {})).filter((row) => !owner || String(row.owner_subject || '') === owner);
    }

    if (name === 'atax_mcp_upsert_capability_usage_v1') {
      const row = {
        ...(p.payload || {}),
        owner_subject: p.owner_subject_in || p.payload?.owner_subject || null,
        provider: p.provider_in || p.payload?.provider || null,
        alias: p.alias_in || p.payload?.alias || null,
        updated_at: new Date().toISOString(),
      };
      await upsert('capability_usage_snapshots', row, ['id', 'owner_subject', 'provider', 'alias']);
      return row;
    }

    if (name === 'atax_mcp_capability_artifacts_list_v1') {
      const result = await all(
        'SELECT row_json FROM atax_state_records WHERE table_name = ? ORDER BY updated_at DESC LIMIT 250',
        ['capability_artifacts'],
      );
      return result.results
        .map((r) => parseJson(r.row_json, {}))
        .filter((row) => (!p.capability_in || row.capability === p.capability_in) &&
                         (!p.artifact_kind_in || row.artifact_kind === p.artifact_kind_in) &&
                         (!p.ci_provider_in || row.ci_provider === p.ci_provider_in));
    }

    if (name === 'atax_working_brain_session_get_v1') {
      const rows = await selectRows('atax_private.mcp_working_brain_sessions', new URLSearchParams(
        'owner_subject=eq.' + encodeURIComponent(p.owner_subject_in || '') +
        '&session_id=eq.' + encodeURIComponent(p.session_id_in || ''),
      ));
      return rows[0] || null;
    }

    if (name === 'atax_working_brain_session_select_v1') {
      const row = {
        owner_subject: p.owner_subject_in || null,
        session_id: p.session_id_in || null,
        working_brain_id: p.working_brain_id_in || null,
        selected_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      };
      await upsert('atax_private.mcp_working_brain_sessions', row, ['owner_subject', 'session_id']);
      return row;
    }

    if (name === 'atax_claim_worker_enrollment_v1') {
      const rows = await selectRows('atax_worker_enrollments', new URLSearchParams(
        'session_id=eq.' + encodeURIComponent(p.session_id_in || ''),
      ));
      return rows[0] || null;
    }

    if (name === 'vision_ledger_list') {
      return (await selectRows('visions', new URLSearchParams('limit=' + String(Math.min(Number(p.limit_in || 100), 500))))).filter((row) => !p.status_in || row.status === p.status_in);
    }

    if (name === 'atax_inference_sync_lease_claim_v1') {
      return { claimed: true, workerId: p.worker_id_in || null, leaseSeconds: Number(p.lease_seconds_in || 120) };
    }

    if (name === 'atax_inference_model_catalog_v2') {
      return selectRows('atax_intelligence_models', new URLSearchParams('limit=250'));
    }

    if (name === 'atax_inference_model_readiness_v1') {
      return selectRows('atax_inference_capacity', new URLSearchParams('limit=250'));
    }

    if (name === 'atax_mcp_routing_execution_record_v1') {
      const row = {
        ...(p.execution_in || {}),
        owner_subject: p.owner_subject_in || p.execution_in?.owner_subject || null,
      };
      if (!row.id) row.id = crypto.randomUUID();
      await upsert('atax_routing_execution_records', row, ['id']);
      return row.id;
    }

    if (name === 'atax_mcp_capability_artifact_register_v1') {
      const row = camelToSnake(p.payload || p.artifact || {});
      if (!row.id) row.id = crypto.randomUUID();
      await upsert('capability_artifacts', row, ['id']);
      return row;
    }

    if (name === 'atax_mcp_workflow_runs_reconcile_stale_v1') {
      return { ok: true, reconciled: 0 };
    }

    if (name === 'atax_inference_capacity_observe_v1') {
      const row = {
        ...(p.payload || {}),
        worker_id: p.worker_id_in || p.payload?.worker_id || null,
        provider: p.provider_in || p.payload?.provider || null,
        updated_at: new Date().toISOString(),
      };
      await upsert('atax_inference_capacity', row, ['id', 'worker_id', 'provider']);
      return row;
    }

    if (name === 'atax_mcp_activity_log_v1') {
      const row = {
        ...(p.payload || {}),
        owner_subject: p.owner_subject_in || p.payload?.owner_subject || null,
        recorded_at: new Date().toISOString(),
      };
      await upsert('atax_activity_log', row, ['id']);
      return row;
    }

    if (name === 'atax_mcp_atx_usage_v1') {
      const row = {
        ...(p.payload || {}),
        owner_subject: p.owner_subject_in || p.payload?.owner_subject || null,
        recorded_at: new Date().toISOString(),
      };
      await upsert('atax_usage_events', row, ['id']);
      return row;
    }

    if (name === 'atax_mcp_metrics_record_v1') {
      const row = {
        ...(p.payload || {}),
        owner_subject: p.owner_subject_in || p.payload?.owner_subject || null,
        recorded_at: new Date().toISOString(),
      };
      await upsert('atax_metrics', row, ['id']);
      return row;
    }

    if (name === 'atax_mcp_ledger_health_v1') {
      return { transport: 'cloudflare-d1', status: 'ok' };
    }

    throw Object.assign(new Error(`D1 RPC not implemented: ${name}`), {
      code: 'RPC_NOT_IMPLEMENTED',
      status: 501,
    });
  }

  async function handleRest(path, options = {}) {
    const clean = String(path || '').replace(/^\/+/, '');
    const tablePath = clean.split('?')[0];
    const table = canonicalTable(tablePath);
    const query = new URLSearchParams(clean.includes('?') ? clean.slice(clean.indexOf('?') + 1) : '');
    const method = String(options.method || 'GET').toUpperCase();

    if (method === 'GET' || method === 'HEAD') {
      const rows = await selectRows(table, query);
      return method === 'HEAD' ? textResponse('', 200) : json(rows, 200);
    }

    if (method === 'POST') {
      let body = options.body;
      if (typeof body === 'string') body = parseJson(body, {});
      const rows = Array.isArray(body) ? body : [body];
      const keys = String(query.get('on_conflict') || '').split(',').map((x) => x.trim()).filter(Boolean);
      for (const row of rows) await upsert(table, row, keys);
      const prefer = String(options.headers?.Prefer || options.headers?.prefer || '');
      return /return=minimal/i.test(prefer) ? textResponse('', 201) : json(rows, 201);
    }

    if (method === 'PATCH') {
      let body = options.body;
      if (typeof body === 'string') body = parseJson(body, {});
      const filters = [];
      for (const [key, raw] of query.entries()) {
        const f = parseFilter(key, raw);
        if (f) filters.push(f);
      }
      const current = await selectRows(table, new URLSearchParams());
      const matchesNow = current.filter((row) => matches(row, filters));
      for (const row of matchesNow) await upsert(table, { ...row, ...body }, ['id']);
      const prefer = String(options.headers?.Prefer || options.headers?.prefer || '');
      return /return=minimal/i.test(prefer) ? textResponse('', 204) : json(matchesNow.map((row) => ({ ...row, ...body })));
    }

    if (method === 'DELETE') {
      const filters = [];
      for (const [key, raw] of query.entries()) {
        const f = parseFilter(key, raw);
        if (f) filters.push(f);
      }
      const deleted = await deleteRows(table, filters);
      return json(deleted);
    }

    return json({ message: 'Unsupported method' }, 405);
  }

  return async function d1Fetch(input, options = {}) {
    const url = new URL(String(input));
    const path = url.pathname;
    try {
      if (path.startsWith('/rest/v1/rpc/')) {
        const name = decodeURIComponent(path.slice('/rest/v1/rpc/'.length));
        const body = typeof options.body === 'string' ? parseJson(options.body, {}) : {};
        return json(await rpc(name, body), 200);
      }
      if (path.startsWith('/rest/v1/')) {
        return handleRest(path.slice('/rest/v1/'.length) + url.search, options);
      }
      if (path.startsWith('/storage/v1/')) {
        return json({ code: 'STORAGE_DISABLED', message: 'Direct database/blob storage is disabled. Use Hydra for large payloads.' }, 410);
      }
      if (path.startsWith('/realtime/v1/api/broadcast')) {
        const body = typeof options.body === 'string' ? parseJson(options.body, {}) : {};
        const messages = Array.isArray(body?.messages) ? body.messages : [];
        for (const message of messages) {
          await run(
            'INSERT INTO atax_state_events(topic,table_name,event_type,payload_json,commit_timestamp) VALUES(?,?,?,?,?)',
            [
              String(message.topic || 'public'),
              String(message.topic || 'public'),
              String(message.event || ''),
              JSON.stringify(message.payload ?? {}),
              new Date().toISOString(),
            ],
          );
        }
        await run(
          'DELETE FROM atax_state_events WHERE commit_timestamp < ?',
          [new Date(Date.now() - 86400000).toISOString()],
        );
        return json({ ok: true }, 200);
      }
      if (path.startsWith('/auth/v1/')) {
        return json({ error: 'AUTH_EXTERNAL' }, 503);
      }
      return json({ error: 'D1 transport path not implemented' }, 501);
    } catch (err) {
      return json({
        code: err?.code || 'D1_TRANSPORT_ERROR',
        message: err instanceof Error ? err.message : String(err),
      }, Number(err?.status) || 500);
    }
  };
}

export async function createD1LedgerDb(database, env = {}, controlPlane = false) {
  const d1Fetch = createD1Fetch(database, env);
  const config = {
    baseUrl: 'https://d1.internal',
    apiKey: 'd1-internal',
  };
  const allowlist = controlPlane ? CONTROL_PLANE_RPC_ALLOWLIST : CANONICAL_RPC_ALLOWLIST;
  const db = createLedgerDb(config, d1Fetch, allowlist);
  const disabledStorage = async () => {
    const error = new Error('Direct database/blob storage is disabled; use Hydra.');
    error.code = 'STORAGE_DISABLED';
    error.status = 410;
    throw error;
  };
  return Object.freeze({
    ...db,
    storage: disabledStorage,
    getAuthUser: async () => null,
  });
}
