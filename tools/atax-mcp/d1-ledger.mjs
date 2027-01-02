/**
 * Cloudflare D1 LedgerDb adapter for ATAX.
 *
 * Implements the canonical LedgerDb contract (`rpc`, `skills`, `skill`, `request`, `ping`)
 * on Cloudflare D1 (SQLite) with strict Hydra storage abstraction:
 * - Zero direct Cloudflare R2 bindings or SDK/S3 calls.
 * - Large capability artifacts and workflow payloads (> 8 KB) are offloaded through
 *   ATAX Hydra (Hydrive) and stored in D1 solely as compact `hydra_payload_refs`.
 * - Uses prepared statements, explicit column projections, and 24h TTL cleanup.
 */

export const D1_DATABASE_TRANSPORT = 'cloudflare-d1';
export const DEFAULT_HYDRA_DRIVE_ID = 'hdrv_mxsnnmyy_jti3otqt';
export const HYDRA_OFFLOAD_THRESHOLD_BYTES = 8 * 1024;
export const DEFAULT_TEMP_RUN_TTL_MS = 24 * 60 * 60 * 1000;

export class D1LedgerError extends Error {
  constructor(message, code = 'D1_LEDGER_ERROR', status = 500, rpcName = null) {
    super(message);
    this.name = 'D1LedgerError';
    this.code = code;
    this.status = status;
    this.rpcName = rpcName;
  }
}

export function isD1TransportEnabled(env) {
  if (!env || typeof env !== 'object') return false;
  const transport = String(env.ATAX_DATABASE_TRANSPORT || '').trim().toLowerCase();
  const hasD1Binding = Boolean(env.ATAX_DB && typeof env.ATAX_DB.prepare === 'function');
  if (transport === D1_DATABASE_TRANSPORT || transport === 'd1') {
    if (!hasD1Binding) {
      throw new D1LedgerError(
        'ATAX_DATABASE_TRANSPORT=cloudflare-d1 is set but env.ATAX_DB D1 binding is missing',
        'D1_BINDING_MISSING',
        500
      );
    }
    return true;
  }
  return false;
}

function safeJsonParse(raw, fallback) {
  if (typeof raw !== 'string' || !raw.trim()) return fallback;
  try {
    return JSON.parse(raw);
  } catch {
    return fallback;
  }
}

function byteLengthUtf8(str) {
  return new TextEncoder().encode(String(str)).byteLength;
}

async function sha256Hex(text) {
  const bytes = new TextEncoder().encode(String(text));
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

/**
 * Offload a payload to ATAX Hydra (Hydrive) instead of direct R2 or bloating D1 rows.
 */
export async function offloadPayloadToHydra(d1, hydraClient, options) {
  const {
    refId,
    logicalPath,
    payload,
    driveId = DEFAULT_HYDRA_DRIVE_ID,
    contentType = 'application/json',
    ownerSubject = 'atax-operator',
  } = options || {};

  if (!hydraClient || typeof hydraClient.writeAsset !== 'function') {
    throw new D1LedgerError(
      'Hydra storage client (writeAsset) is required for capability/blob offloading; direct R2 is forbidden',
      'HYDRA_CLIENT_REQUIRED',
      500
    );
  }
  if (!refId || !logicalPath) {
    throw new D1LedgerError('refId and logicalPath are required for Hydra offload', 'INVALID_ARGUMENT', 400);
  }

  const serialized = typeof payload === 'string' ? payload : JSON.stringify(payload ?? null);
  const byteSize = byteLengthUtf8(serialized);
  const sha256 = await sha256Hex(serialized);

  const writeRes = await hydraClient.writeAsset({
    drive_id: driveId,
    logical_path: logicalPath,
    content: serialized,
    content_type: contentType,
    owner_subject: ownerSubject,
  });

  const assetId = writeRes?.asset_id || writeRes?.assetId || writeRes?.id || null;
  await d1
    .prepare(
      `INSERT INTO hydra_payload_refs
        (ref_id, drive_id, logical_path, asset_id, content_type, byte_size, sha256, owner_subject)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(ref_id) DO UPDATE SET
         asset_id = excluded.asset_id,
         content_type = excluded.content_type,
         byte_size = excluded.byte_size,
         sha256 = excluded.sha256`
    )
    .bind(refId, driveId, logicalPath, assetId, contentType, byteSize, sha256, ownerSubject)
    .run();

  return { refId, driveId, logicalPath, assetId, contentType, byteSize, sha256 };
}

/**
 * Hydrate a payload previously offloaded to ATAX Hydra (Hydrive).
 */
export async function hydratePayloadFromHydra(d1, hydraClient, refId) {
  if (!hydraClient || typeof hydraClient.readAsset !== 'function') {
    throw new D1LedgerError(
      'Hydra storage client (readAsset) is required to hydrate offloaded payloads',
      'HYDRA_CLIENT_REQUIRED',
      500
    );
  }

  const row = await d1
    .prepare(
      `SELECT ref_id, drive_id, logical_path, asset_id, content_type, byte_size, sha256, owner_subject
         FROM hydra_payload_refs
        WHERE ref_id = ?
        LIMIT 1`
    )
    .bind(refId)
    .first();

  if (!row) {
    throw new D1LedgerError(`Hydra payload reference not found: ${refId}`, 'NOT_FOUND', 404);
  }

  const asset = await hydraClient.readAsset({
    drive_id: row.drive_id,
    logical_path: row.logical_path,
    asset_id: row.asset_id || undefined,
    owner_subject: row.owner_subject,
  });

  const rawContent = asset?.content ?? asset?.data ?? null;
  const parsed =
    row.content_type === 'application/json' && typeof rawContent === 'string'
      ? safeJsonParse(rawContent, rawContent)
      : rawContent;

  return {
    ref: {
      refId: row.ref_id,
      driveId: row.drive_id,
      logicalPath: row.logical_path,
      assetId: row.asset_id,
      contentType: row.content_type,
      byteSize: row.byte_size,
      sha256: row.sha256,
    },
    content: parsed,
  };
}

export function createD1LedgerDb(d1, options = {}) {
  if (!d1 || typeof d1.prepare !== 'function') {
    throw new D1LedgerError('A valid Cloudflare D1 binding is required', 'D1_BINDING_MISSING', 500);
  }
  const hydraClient = options.hydraClient || null;
  const defaultDriveId = options.driveId || DEFAULT_HYDRA_DRIVE_ID;

  async function loadRuntimeConfig(scopeFilter = null) {
    const settingsQuery = scopeFilter
      ? d1
          .prepare('SELECT key, value FROM mcp_runtime_settings WHERE scope = ? ORDER BY key ASC')
          .bind(scopeFilter)
      : d1.prepare('SELECT key, value FROM mcp_runtime_settings ORDER BY key ASC');

    const settingsRes = await settingsQuery.all();
    const settings = {};
    for (const row of settingsRes?.results || []) {
      settings[row.key] = row.value;
    }

    if (scopeFilter === 'socket') {
      return settings;
    }

    const accountsRes = await d1
      .prepare(
        `SELECT provider, alias, account_id, token, metadata_json
           FROM provider_vault_accounts
          WHERE enabled = 1
          ORDER BY provider ASC, alias ASC`
      )
      .all();

    const accounts = (accountsRes?.results || []).map((row) => ({
      provider: row.provider,
      alias: row.alias,
      accountId: row.account_id ?? null,
      token: row.token,
      metadata: safeJsonParse(row.metadata_json, {}),
    }));

    return { settings, accounts };
  }

  async function cleanupExpiredRuns(nowIso = new Date().toISOString()) {
    const res = await d1
      .prepare(
        `DELETE FROM workflow_runs
          WHERE workflow_kind = 'temporary'
            AND expires_at IS NOT NULL
            AND expires_at <= ?`
      )
      .bind(nowIso)
      .run();
    return {
      deleted: Number(res?.meta?.changes || 0),
      cutoffIso: nowIso,
    };
  }

  async function upsertCapabilityArtifact(params) {
    const {
      artifact_id,
      slug,
      category = 'stock',
      provider = 'hydra',
      metadata = {},
      content,
      content_type = 'application/json',
      drive_id = defaultDriveId,
      owner_subject = 'atax-operator',
    } = params || {};

    if (!artifact_id || !slug || content === undefined) {
      throw new D1LedgerError('artifact_id, slug, and content are required', 'INVALID_ARGUMENT', 400);
    }

    const refId = `href_cap_${slug}`;
    const logicalPath = `capabilities/${category}/${slug}`;
    const ref = await offloadPayloadToHydra(d1, hydraClient, {
      refId,
      logicalPath,
      payload: content,
      driveId: drive_id,
      contentType: content_type,
      ownerSubject: owner_subject,
    });

    await d1
      .prepare(
        `INSERT INTO capability_artifacts
          (artifact_id, slug, category, provider, metadata_json, hydra_ref, sha256, size_bytes)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(slug) DO UPDATE SET
           category = excluded.category,
           provider = excluded.provider,
           metadata_json = excluded.metadata_json,
           hydra_ref = excluded.hydra_ref,
           sha256 = excluded.sha256,
           size_bytes = excluded.size_bytes,
           updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')`
      )
      .bind(
        artifact_id,
        slug,
        category,
        provider,
        JSON.stringify(metadata || {}),
        ref.refId,
        ref.sha256,
        ref.byteSize
      )
      .run();

    return {
      artifactId: artifact_id,
      slug,
      category,
      provider,
      hydraRef: ref.refId,
      logicalPath: ref.logicalPath,
      sizeBytes: ref.byteSize,
      sha256: ref.sha256,
    };
  }

  async function getCapabilityArtifact(params) {
    const slug = String(params?.slug || '').trim();
    if (!slug) {
      throw new D1LedgerError('slug is required', 'INVALID_ARGUMENT', 400);
    }
    const row = await d1
      .prepare(
        `SELECT artifact_id, slug, category, provider, metadata_json, hydra_ref, sha256, size_bytes, updated_at
           FROM capability_artifacts
          WHERE slug = ?
          LIMIT 1`
      )
      .bind(slug)
      .first();

    if (!row) return null;

    const hydrated = params?.include_content === false
      ? null
      : await hydratePayloadFromHydra(d1, hydraClient, row.hydra_ref);

    return {
      artifactId: row.artifact_id,
      slug: row.slug,
      category: row.category,
      provider: row.provider,
      metadata: safeJsonParse(row.metadata_json, {}),
      hydraRef: row.hydra_ref,
      sha256: row.sha256,
      sizeBytes: row.size_bytes,
      updatedAt: row.updated_at,
      content: hydrated ? hydrated.content : undefined,
    };
  }

  return {
    transport: D1_DATABASE_TRANSPORT,
    d1,
    hydraClient,

    async ping() {
      const row = await d1.prepare('SELECT 1 AS ok').first();
      return Number(row?.ok) === 1;
    },

    async skills(term = '') {
      const cleaned = String(term || '').trim();
      if (!cleaned) {
        const res = await d1
          .prepare('SELECT slug, name, description, tags_json, hydra_ref, updated_at FROM skills WHERE active = 1 ORDER BY slug ASC LIMIT 100')
          .all();
        return (res?.results || []).map((r) => ({
          slug: r.slug,
          name: r.name,
          description: r.description,
          tags: safeJsonParse(r.tags_json, []),
          hydraRef: r.hydra_ref ?? null,
          updatedAt: r.updated_at,
        }));
      }
      const pattern = `%${cleaned}%`;
      const res = await d1
        .prepare(
          `SELECT slug, name, description, tags_json, hydra_ref, updated_at
             FROM skills
            WHERE active = 1
              AND (slug LIKE ? OR name LIKE ? OR description LIKE ?)
            ORDER BY slug ASC
            LIMIT 50`
        )
        .bind(pattern, pattern, pattern)
        .all();
      return (res?.results || []).map((r) => ({
        slug: r.slug,
        name: r.name,
        description: r.description,
        tags: safeJsonParse(r.tags_json, []),
        hydraRef: r.hydra_ref ?? null,
        updatedAt: r.updated_at,
      }));
    },

    async skill(slug) {
      const row = await d1
        .prepare(
          `SELECT slug, name, description, content, hydra_ref, tags_json, updated_at
             FROM skills
            WHERE slug = ? AND active = 1
            LIMIT 1`
        )
        .bind(String(slug || '').trim())
        .first();
      if (!row) return null;
      let content = row.content;
      if (!content && row.hydra_ref && hydraClient) {
        const hydrated = await hydratePayloadFromHydra(d1, hydraClient, row.hydra_ref);
        content = hydrated.content;
      }
      return {
        slug: row.slug,
        name: row.name,
        description: row.description,
        content,
        hydraRef: row.hydra_ref ?? null,
        tags: safeJsonParse(row.tags_json, []),
        updatedAt: row.updated_at,
      };
    },

    async rpc(name, params = {}) {
      switch (name) {
        case 'atax_mcp_runtime_config_v1':
          return loadRuntimeConfig(null);
        case 'atax_mcp_socket_config_v1':
          return loadRuntimeConfig('socket');
        case 'atax_cleanup_expired_runs_v1':
          return cleanupExpiredRuns(params?.now_iso || new Date().toISOString());
        case 'atax_capability_artifact_upsert_v1':
          return upsertCapabilityArtifact(params);
        case 'atax_capability_artifact_get_v1':
          return getCapabilityArtifact(params);
        case 'atax_workflow_run_history_v1': {
          const limit = Math.max(1, Math.min(200, Number(params?.limit || 50)));
          const sinceIso = String(params?.since_iso || '1970-01-01T00:00:00.000Z');
          const res = await d1
            .prepare(
              `SELECT run_id, workflow_id, workflow_name, workflow_kind, workflow_revision,
                      status, duration_ms, step_count, started_at, completed_at,
                      failure_json, output_summary_json, hydra_ref
                 FROM workflow_runs
                WHERE started_at >= ?
                ORDER BY started_at DESC
                LIMIT ?`
            )
            .bind(sinceIso, limit)
            .all();
          return (res?.results || []).map((r) => ({
            runId: r.run_id,
            workflowId: r.workflow_id,
            workflowName: r.workflow_name,
            workflowKind: r.workflow_kind,
            workflowRevision: r.workflow_revision,
            status: r.status,
            durationMs: r.duration_ms,
            stepCount: r.step_count,
            startedAt: r.started_at,
            completedAt: r.completed_at,
            failure: safeJsonParse(r.failure_json, null),
            finalOutputSummary: safeJsonParse(r.output_summary_json, null),
            hydraRef: r.hydra_ref ?? null,
          }));
        }
        default:
          throw new D1LedgerError(
            `RPC "${name}" is not yet migrated to D1LedgerDb`,
            'D1_RPC_UNSUPPORTED',
            501,
            name
          );
      }
    },

    async request(path) {
      throw new D1LedgerError(
        `Direct PostgREST path "${path}" is not supported on Cloudflare D1; use D1 RPCs and Hydra refs`,
        'D1_REST_UNSUPPORTED',
        501
      );
    },

    cleanupExpiredRuns,
    offloadPayload: (opts) => offloadPayloadToHydra(d1, hydraClient, opts),
    hydratePayload: (refId) => hydratePayloadFromHydra(d1, hydraClient, refId),
  };
}

export async function openD1Ledger(bootstrapEnv, options = {}) {
  if (!bootstrapEnv?.ATAX_DB) {
    throw new D1LedgerError('Missing Cloudflare D1 binding ATAX_DB', 'D1_BINDING_MISSING', 500);
  }
  return createD1LedgerDb(bootstrapEnv.ATAX_DB, options);
}
