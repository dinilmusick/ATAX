/**
 * Cloudflare D1 implementations of ATAX request-scoped context RPCs.
 * Targets atax-state D1 (ATAX_DB binding) to eliminate Supabase egress on hot context calls.
 */

export function nowIso(value) {
  if (typeof value === 'string' && value.trim()) return value.trim();
  return new Date().toISOString();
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

export function parsePositiveInt(value, fallback, min = 1, max = 1000) {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, Math.trunc(n)));
}

function hydrateActionRow(row) {
  if (!row) return null;
  return {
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
    last_accessed_at: row.last_accessed_at ?? null,
  };
}

function hydrateCacheRow(row) {
  if (!row) return null;
  return {
    cache_key: row.cache_key,
    principal_id: row.principal_id,
    client_id: row.client_id ?? '',
    lookup_mode: row.lookup_mode,
    action_id: row.action_id ?? null,
    working_brain_id: row.working_brain_id ?? null,
    input_fingerprint: row.input_fingerprint,
    source_revisions: fromJson(row.source_revisions_json, {}),
    retrieval_spec: fromJson(row.retrieval_spec_json, {}),
    context_payload: fromJson(row.context_payload_json, {}),
    created_at: row.created_at,
    expires_at: row.expires_at,
    hit_count: Number(row.hit_count ?? 0),
    last_hit_at: row.last_hit_at ?? null,
  };
}

export async function handleD1ContextRpc(db, fnName, args = {}) {
  const now = nowIso(args.p_now);
  switch (fnName) {
    case 'atax_context_record_action': {
      const actionId = String(args.p_action_id || crypto.randomUUID());
      const principalId = String(args.p_principal_id || '');
      const clientId = String(args.p_client_id || '');
      const actionName = String(args.p_action_name || 'unknown');
      const workingBrainId = args.p_working_brain_id ?? null;
      const semanticTags = toJson(args.p_semantic_tags, '[]');
      const actionMetadata = toJson(args.p_action_metadata, '{}');
      const actionResultSummary = toJson(args.p_action_result_summary, '{}');
      const expiresAt = nowIso(
        args.p_expires_at || new Date(Date.now() + 4 * 3600_000).toISOString(),
      );
      await db
        .prepare(
          `INSERT INTO atax_action_context_records (
            action_id, principal_id, client_id, action_name, working_brain_id,
            semantic_tags_json, action_metadata_json, action_result_summary_json,
            created_at, expires_at, last_accessed_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL)
          ON CONFLICT(action_id) DO UPDATE SET
            action_name = excluded.action_name,
            working_brain_id = excluded.working_brain_id,
            semantic_tags_json = excluded.semantic_tags_json,
            action_metadata_json = excluded.action_metadata_json,
            action_result_summary_json = excluded.action_result_summary_json,
            expires_at = excluded.expires_at`,
        )
        .bind(
          actionId,
          principalId,
          clientId,
          actionName,
          workingBrainId,
          semanticTags,
          actionMetadata,
          actionResultSummary,
          now,
          expiresAt,
        )
        .run();
      const row = await db
        .prepare(`SELECT * FROM atax_action_context_records WHERE action_id = ?`)
        .bind(actionId)
        .first();
      return row ? [hydrateActionRow(row)] : [];
    }

    case 'atax_context_get_action': {
      const actionId = String(args.p_action_id || '');
      const principalId = String(args.p_principal_id || '');
      const clientId = String(args.p_client_id || '');
      const row = await db
        .prepare(
          `SELECT * FROM atax_action_context_records
           WHERE action_id = ? AND principal_id = ? AND client_id = ? AND expires_at > ?`,
        )
        .bind(actionId, principalId, clientId, now)
        .first();
      if (!row) return [];
      await db
        .prepare(`UPDATE atax_action_context_records SET last_accessed_at = ? WHERE action_id = ?`)
        .bind(now, actionId)
        .run();
      row.last_accessed_at = now;
      return [hydrateActionRow(row)];
    }

    case 'atax_context_cache_get': {
      const cacheKey = String(args.p_cache_key || '');
      const principalId = String(args.p_principal_id || '');
      const clientId = String(args.p_client_id || '');
      const row = await db
        .prepare(
          `SELECT * FROM atax_context_retrieval_cache
           WHERE cache_key = ? AND principal_id = ? AND client_id = ? AND expires_at > ?`,
        )
        .bind(cacheKey, principalId, clientId, now)
        .first();
      if (!row) return [];
      const nextHits = Number(row.hit_count ?? 0) + 1;
      await db
        .prepare(
          `UPDATE atax_context_retrieval_cache SET hit_count = ?, last_hit_at = ? WHERE cache_key = ?`,
        )
        .bind(nextHits, now, cacheKey)
        .run();
      row.hit_count = nextHits;
      row.last_hit_at = now;
      return [hydrateCacheRow(row)];
    }

    case 'atax_context_cache_put': {
      const cacheKey = String(args.p_cache_key || '');
      const principalId = String(args.p_principal_id || '');
      const clientId = String(args.p_client_id || '');
      const lookupMode = String(args.p_lookup_mode || 'action');
      const actionId = args.p_action_id ?? null;
      const workingBrainId = args.p_working_brain_id ?? null;
      const inputFingerprint = String(args.p_input_fingerprint || '');
      const sourceRevisions = toJson(args.p_source_revisions, '{}');
      const retrievalSpec = toJson(args.p_retrieval_spec, '{}');
      const contextPayload = toJson(args.p_context_payload, '{}');
      const expiresAt = nowIso(
        args.p_expires_at || new Date(Date.now() + 900_000).toISOString(),
      );
      await db
        .prepare(
          `INSERT INTO atax_context_retrieval_cache (
            cache_key, principal_id, client_id, lookup_mode, action_id, working_brain_id,
            input_fingerprint, source_revisions_json, retrieval_spec_json, context_payload_json,
            created_at, expires_at, hit_count, last_hit_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, NULL)
          ON CONFLICT(cache_key) DO UPDATE SET
            lookup_mode = excluded.lookup_mode,
            action_id = excluded.action_id,
            working_brain_id = excluded.working_brain_id,
            input_fingerprint = excluded.input_fingerprint,
            source_revisions_json = excluded.source_revisions_json,
            retrieval_spec_json = excluded.retrieval_spec_json,
            context_payload_json = excluded.context_payload_json,
            expires_at = excluded.expires_at`,
        )
        .bind(
          cacheKey,
          principalId,
          clientId,
          lookupMode,
          actionId,
          workingBrainId,
          inputFingerprint,
          sourceRevisions,
          retrievalSpec,
          contextPayload,
          now,
          expiresAt,
        )
        .run();
      const row = await db
        .prepare(`SELECT * FROM atax_context_retrieval_cache WHERE cache_key = ?`)
        .bind(cacheKey)
        .first();
      return row ? [hydrateCacheRow(row)] : [];
    }

    case 'atax_context_cleanup_expired': {
      const limit = parsePositiveInt(args.p_limit, 500, 1, 5000);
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
      return [
        {
          deleted_actions: Number(aRes?.meta?.changes ?? 0),
          deleted_cache: Number(cRes?.meta?.changes ?? 0),
        },
      ];
    }

    default:
      return undefined;
  }
}
