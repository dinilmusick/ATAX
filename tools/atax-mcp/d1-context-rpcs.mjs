/**
 * Cloudflare D1 implementations of ATAX request-scoped context RPCs (_v1).
 * Matches supabase/migrations/20261210120000_request_scoped_context_orchestration.sql.
 */

export function nowIso(value) {
  if (typeof value === 'string' && value.trim()) return value.trim();
  return new Date().toISOString();
}

export function addSecondsIso(baseIso, seconds) {
  const ms = Date.parse(baseIso) || Date.now();
  return new Date(ms + seconds * 1000).toISOString();
}

export function toJson(value, fallback = '{}') {
  if (value === undefined || value === null) return fallback;
  if (typeof value === 'string') return value;
  try {
    return JSON.stringify(value);
  } catch {
    return fallback;
  }
}

export function fromJson(value, fallback = null) {
  if (value === undefined || value === null) return fallback;
  if (typeof value !== 'string') return value;
  try {
    return JSON.parse(value);
  } catch {
    return fallback;
  }
}

export function clampInt(value, fallback, min, max) {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, Math.trunc(n)));
}

export async function handleD1ContextRpc(db, fnName, args = {}) {
  const now = nowIso();
  switch (fnName) {
    case 'atax_context_action_register_v1': {
      const actionId = String(args.action_id_in ?? '').trim();
      const principalId = String(args.principal_id_in ?? '').trim();
      const clientId = String(args.client_id_in ?? '').trim();
      const actionName = String(args.action_name_in ?? '').trim();
      if (actionId.length < 4 || actionId.length > 160) throw new Error('Invalid action_id');
      if (principalId.length < 1 || principalId.length > 160) throw new Error('Invalid principal_id');
      if (actionName.length < 1 || actionName.length > 160) throw new Error('Invalid action_name');

      const ttlSeconds = clampInt(args.ttl_seconds_in, 14400, 60, 86400);
      const expiresAt = addSecondsIso(now, ttlSeconds);
      const workingBrainId = String(args.working_brain_id_in ?? '').trim() || null;
      const semanticTags = Array.isArray(args.semantic_tags_in) ? args.semantic_tags_in : [];
      const actionMetadata =
        args.action_metadata_in && typeof args.action_metadata_in === 'object' && !Array.isArray(args.action_metadata_in)
          ? args.action_metadata_in
          : {};
      const actionResultSummary =
        args.action_result_summary_in &&
        typeof args.action_result_summary_in === 'object' &&
        !Array.isArray(args.action_result_summary_in)
          ? args.action_result_summary_in
          : {};

      const existing = await db
        .prepare(`SELECT * FROM atax_action_context_records WHERE action_id = ?`)
        .bind(actionId)
        .first();
      if (existing) {
        if (existing.principal_id !== principalId || (existing.client_id ?? '') !== clientId) {
          return {
            ok: false,
            status: 'conflict',
            error: 'action_id already bound to another principal or client',
          };
        }
        return { ok: false, status: 'duplicate', error: 'action_id already registered' };
      }

      await db
        .prepare(
          `INSERT INTO atax_action_context_records (
            action_id, principal_id, client_id, action_name, working_brain_id,
            semantic_tags_json, action_metadata_json, action_result_summary_json,
            created_at, expires_at, last_accessed_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL)`,
        )
        .bind(
          actionId,
          principalId,
          clientId,
          actionName,
          workingBrainId,
          toJson(semanticTags, '[]'),
          toJson(actionMetadata, '{}'),
          toJson(actionResultSummary, '{}'),
          now,
          expiresAt,
        )
        .run();

      return {
        ok: true,
        status: 'registered',
        action_id: actionId,
        principal_id: principalId,
        client_id: clientId,
        action_name: actionName,
        working_brain_id: workingBrainId,
        semantic_tags: semanticTags,
        created_at: now,
        expires_at: expiresAt,
      };
    }

    case 'atax_context_action_get_v1': {
      const actionId = String(args.action_id_in ?? '').trim();
      const principalId = String(args.principal_id_in ?? '').trim();
      const clientId = String(args.client_id_in ?? '').trim();
      if (!actionId || !principalId) return { found: false, status: 'not_found' };

      const row = await db
        .prepare(`SELECT * FROM atax_action_context_records WHERE action_id = ?`)
        .bind(actionId)
        .first();
      if (!row) return { found: false, status: 'not_found' };
      if (row.principal_id !== principalId || (row.client_id ?? '') !== clientId) {
        return { found: false, status: 'forbidden' };
      }
      if (row.expires_at <= now) {
        await db.prepare(`DELETE FROM atax_action_context_records WHERE action_id = ?`).bind(actionId).run();
        return { found: false, status: 'expired', expired_at: row.expires_at };
      }
      await db
        .prepare(`UPDATE atax_action_context_records SET last_accessed_at = ? WHERE action_id = ?`)
        .bind(now, actionId)
        .run();
      return {
        found: true,
        status: 'ok',
        record: {
          action_id: row.action_id,
          principal_id: row.principal_id,
          client_id: row.client_id ?? '',
          action_name: row.action_name,
          working_brain_id: row.working_brain_id ?? null,
          semantic_tags: fromJson(row.semantic_tags_json, []),
          action_metadata: fromJson(row.action_metadata_json, {}),
          action_result_summary: fromJson(row.action_result_summary_json, {}),
          created_at: row.created_at,
          expires_at: row.expires_at,
          last_accessed_at: now,
        },
      };
    }

    case 'atax_context_cache_get_v1': {
      const cacheKey = String(args.cache_key_in ?? '').trim();
      const principalId = String(args.principal_id_in ?? '').trim();
      const clientId = String(args.client_id_in ?? '').trim();
      if (!cacheKey || !principalId) return { hit: false };

      const row = await db
        .prepare(
          `SELECT * FROM atax_context_retrieval_cache
           WHERE cache_key = ? AND principal_id = ? AND client_id = ?`,
        )
        .bind(cacheKey, principalId, clientId)
        .first();
      if (!row) return { hit: false };
      if (row.expires_at <= now) {
        await db.prepare(`DELETE FROM atax_context_retrieval_cache WHERE cache_key = ?`).bind(cacheKey).run();
        return { hit: false, expired: true };
      }
      const nextHits = Number(row.hit_count ?? 0) + 1;
      await db
        .prepare(`UPDATE atax_context_retrieval_cache SET hit_count = ?, last_hit_at = ? WHERE cache_key = ?`)
        .bind(nextHits, now, cacheKey)
        .run();
      return {
        hit: true,
        record: {
          cache_key: row.cache_key,
          lookup_mode: row.lookup_mode,
          action_id: row.action_id ?? null,
          working_brain_id: row.working_brain_id ?? null,
          input_fingerprint: row.input_fingerprint,
          source_revisions: fromJson(row.source_revisions_json, {}),
          retrieval_spec: fromJson(row.retrieval_spec_json, {}),
          context_payload: fromJson(row.context_payload_json, {}),
          created_at: row.created_at,
          expires_at: row.expires_at,
          hit_count: nextHits,
        },
      };
    }

    case 'atax_context_cache_put_v1': {
      const cacheKey = String(args.cache_key_in ?? '').trim();
      const principalId = String(args.principal_id_in ?? '').trim();
      const clientId = String(args.client_id_in ?? '').trim();
      const lookupMode = String(args.lookup_mode_in ?? '').trim();
      if (cacheKey.length < 8 || cacheKey.length > 160) throw new Error('Invalid cache_key');
      if (!principalId) throw new Error('Invalid principal_id');
      if (lookupMode !== 'action' && lookupMode !== 'query') throw new Error('Invalid lookup_mode');

      const ttlSeconds = clampInt(args.ttl_seconds_in, 14400, 60, 86400);
      const expiresAt = addSecondsIso(now, ttlSeconds);
      const existing = await db
        .prepare(`SELECT principal_id, client_id FROM atax_context_retrieval_cache WHERE cache_key = ?`)
        .bind(cacheKey)
        .first();
      if (existing && (existing.principal_id !== principalId || (existing.client_id ?? '') !== clientId)) {
        return { ok: false, status: 'conflict', error: 'cache_key belongs to another principal or client' };
      }

      await db
        .prepare(
          `INSERT INTO atax_context_retrieval_cache (
            cache_key, principal_id, client_id, lookup_mode, action_id, working_brain_id,
            input_fingerprint, source_revisions_json, retrieval_spec_json, context_payload_json,
            created_at, expires_at, hit_count, last_hit_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, NULL)
          ON CONFLICT(cache_key) DO UPDATE SET
            source_revisions_json = excluded.source_revisions_json,
            retrieval_spec_json = excluded.retrieval_spec_json,
            context_payload_json = excluded.context_payload_json,
            expires_at = excluded.expires_at,
            created_at = excluded.created_at`,
        )
        .bind(
          cacheKey,
          principalId,
          clientId,
          lookupMode,
          String(args.action_id_in ?? '').trim() || null,
          String(args.working_brain_id_in ?? '').trim() || null,
          String(args.input_fingerprint_in ?? '').trim(),
          toJson(args.source_revisions_in, '{}'),
          toJson(args.retrieval_spec_in, '{}'),
          toJson(args.context_payload_in, '{}'),
          now,
          expiresAt,
        )
        .run();

      return { ok: true, cache_key: cacheKey, expires_at: expiresAt };
    }

    case 'atax_context_expired_cleanup_v1': {
      const limit = clampInt(args.limit_in, 500, 1, 5000);
      const aRes = await db
        .prepare(
          `DELETE FROM atax_action_context_records WHERE action_id IN (
            SELECT action_id FROM atax_action_context_records WHERE expires_at <= ? LIMIT ?
          )`,
        )
        .bind(now, limit)
        .run();
      const cRes = await db
        .prepare(
          `DELETE FROM atax_context_retrieval_cache WHERE cache_key IN (
            SELECT cache_key FROM atax_context_retrieval_cache WHERE expires_at <= ? LIMIT ?
          )`,
        )
        .bind(now, limit)
        .run();
      return {
        ok: true,
        deleted_action_records: Number(aRes?.meta?.changes ?? 0),
        deleted_cache_records: Number(cRes?.meta?.changes ?? 0),
        cleaned_at: now,
      };
    }

    default:
      return undefined;
  }
}
