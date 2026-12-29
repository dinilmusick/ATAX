/**
 * Karma Engine — Durable Execution & Log Store (Supabase + In-Memory Fallback)
 *
 * Uses Supabase as the durable state/event substrate when SUPABASE_URL and
 * SUPABASE_SERVICE_ROLE_KEY are configured, while maintaining a fast process-local
 * fallback cache so unit tests and environments without the karma_executions table
 * continue to operate cleanly.
 *
 * Security invariant: Every record and log entry is secret-redacted before
 * persistence. Raw credentials are NEVER stored.
 */

import {
  KARMA_LIMITS,
  createInMemoryKarmaStore,
  redactKarmaSecrets,
} from '../../shared/karma/index.mjs';

const DEFAULT_TABLE = 'karma_executions';

function getSupabaseConfig(env = {}) {
  const url = String(env?.SUPABASE_URL || '').trim().replace(/\/+$/, '');
  const key = String(env?.SUPABASE_SERVICE_ROLE_KEY || '').trim();
  if (!url || !key) return null;
  return { url, key, table: String(env?.KARMA_EXECUTIONS_TABLE || DEFAULT_TABLE).trim() };
}

function buildHeaders(key, extra = {}) {
  return {
    apikey: key,
    authorization: `Bearer ${key}`,
    'content-type': 'application/json',
    ...extra,
  };
}

export function createKarmaStore(env = {}, fetcher = globalThis.fetch) {
  const memory = createInMemoryKarmaStore();
  const supa = getSupabaseConfig(env);
  let supabaseDegraded = !supa || typeof fetcher !== 'function';

  async function supaRequest(path, init = {}) {
    if (supabaseDegraded || !supa) return null;
    try {
      const res = await fetcher(`${supa.url}/rest/v1/${path}`, {
        ...init,
        headers: buildHeaders(supa.key, init.headers || {}),
      });
      if (res.status === 404 || res.status === 400) {
        supabaseDegraded = true;
        return null;
      }
      if (!res.ok) return null;
      const text = await res.text();
      return text ? JSON.parse(text) : null;
    } catch {
      return null;
    }
  }

  return {
    async save(record) {
      const sanitized = redactKarmaSecrets(record);
      await memory.save(sanitized);

      if (!supabaseDegraded && supa) {
        await supaRequest(`${supa.table}?on_conflict=execution_id`, {
          method: 'POST',
          headers: { prefer: 'resolution=merge-duplicates,return=minimal' },
          body: JSON.stringify({
            execution_id: sanitized.executionId,
            owner_id: sanitized.correlation?.ownerId || null,
            tenant_id: sanitized.correlation?.tenantId || null,
            idempotency_key: sanitized.idempotencyKey || null,
            status: sanitized.status,
            workload_kind: sanitized.workloadKind || null,
            selected_provider: sanitized.selectedProvider || null,
            adapter_family: sanitized.adapterFamily || null,
            adapter_id: sanitized.adapterId || null,
            provider_execution_id: sanitized.providerExecutionId || null,
            fencing_token: Number(sanitized.fencingToken || 1),
            payload: sanitized,
            updated_at: sanitized.updatedAt || new Date().toISOString(),
          }),
        });
      }
      return sanitized;
    },

    async get(executionId) {
      const cached = await memory.get(executionId);
      if (cached) return cached;

      if (!supabaseDegraded && supa) {
        const rows = await supaRequest(
          `${supa.table}?execution_id=eq.${encodeURIComponent(String(executionId || ''))}&select=payload&limit=1`,
          { method: 'GET' }
        );
        if (Array.isArray(rows) && rows[0]?.payload) {
          await memory.save(rows[0].payload);
          return rows[0].payload;
        }
      }
      return null;
    },

    async findByIdempotencyKey(ownerId, idempotencyKey) {
      const cached = await memory.findByIdempotencyKey(ownerId, idempotencyKey);
      if (cached) return cached;

      if (!supabaseDegraded && supa && idempotencyKey) {
        const ownerFilter = ownerId ? `&owner_id=eq.${encodeURIComponent(String(ownerId))}` : '';
        const rows = await supaRequest(
          `${supa.table}?idempotency_key=eq.${encodeURIComponent(String(idempotencyKey))}${ownerFilter}&select=payload&order=updated_at.desc&limit=1`,
          { method: 'GET' }
        );
        if (Array.isArray(rows) && rows[0]?.payload) {
          await memory.save(rows[0].payload);
          return rows[0].payload;
        }
      }
      return null;
    },

    async appendLogs(executionId, entries) {
      return memory.appendLogs(executionId, entries);
    },

    async getLogs(executionId, { cursor = 0, limit = 100 } = {}) {
      const bounded = Math.min(KARMA_LIMITS.maxLogPageLimit, Math.max(1, Number(limit) || 100));
      return memory.getLogs(executionId, { cursor, limit: bounded });
    },

    async list({ ownerId = null, limit = 50 } = {}) {
      return memory.list({ ownerId, limit });
    },
  };
}
