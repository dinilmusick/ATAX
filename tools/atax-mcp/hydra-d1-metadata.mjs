/**
 * Standalone Hydra Metadata Catalog D1 Client.
 * Strictly isolated onto Hydra's dedicated Cloudflare D1 database
 * (`hydra-metadata` on DEXTRO1N1LAEVO, $0 egress) — never shares tables
 * with ATAX's Supabase cold/auth DB or ATAX's `atax-state` D1 hot-state DB,
 * and never binds Cloudflare R2 directly.
 */

export const HYDRA_D1_DEFAULTS = Object.freeze({
  databaseName: 'hydra-metadata',
  databaseId: '09237378-316f-4255-8f48-c29c373fda87',
  accountId: '38bdf043bc4cb132cfc22b13d597ca2e',
});

export function resolveHydraD1Config(env = {}) {
  const accountId = String(env.HYDRA_D1_ACCOUNT_ID || HYDRA_D1_DEFAULTS.accountId).trim();
  const databaseId = String(env.HYDRA_D1_DATABASE_ID || HYDRA_D1_DEFAULTS.databaseId).trim();
  const apiToken = String(env.HYDRA_D1_API_TOKEN || env.HYDRA_D1_CLOUDFLARE_API_TOKEN || '').trim();
  const hasBinding = Boolean(env.HYDRA_DB && typeof env.HYDRA_DB.prepare === 'function');
  return {
    transport: hasBinding ? 'd1-binding' : apiToken ? 'd1-http-api' : 'unconfigured',
    accountId,
    databaseId,
    databaseName: HYDRA_D1_DEFAULTS.databaseName,
    hasBinding,
    hasApiToken: Boolean(apiToken),
  };
}

export function createHydraD1MetadataClient(env = {}, options = {}) {
  const config = resolveHydraD1Config(env);
  const fetchImpl = options.fetchImpl || globalThis.fetch;

  async function query(sql, params = []) {
    if (config.hasBinding) {
      const stmt = env.HYDRA_DB.prepare(sql);
      const bound = params.length ? stmt.bind(...params) : stmt;
      const res = await bound.all();
      return res?.results || [];
    }
    const token = String(env.HYDRA_D1_API_TOKEN || env.HYDRA_D1_CLOUDFLARE_API_TOKEN || '').trim();
    if (!token) {
      throw new Error('Hydra D1 metadata client requires HYDRA_DB binding or HYDRA_D1_API_TOKEN.');
    }
    const url = `https://api.cloudflare.com/client/v4/accounts/${config.accountId}/d1/database/${config.databaseId}/query`;
    const response = await fetchImpl(url, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ sql, params }),
    });
    const payload = await response.json();
    if (!response.ok || payload?.success === false) {
      const msg = payload?.errors?.[0]?.message || `Hydra D1 HTTP ${response.status}`;
      throw new Error(msg);
    }
    return payload?.result?.[0]?.results || [];
  }

  return {
    config,
    query,
    async listDrives(ownerSubject) {
      return query(
        `SELECT * FROM hydra_drives WHERE owner_subject = ? ORDER BY updated_at DESC`,
        [String(ownerSubject || '')],
      );
    },
    async listShards(driveId) {
      return query(
        `SELECT * FROM hydra_shards WHERE drive_id = ? ORDER BY priority ASC, created_at ASC`,
        [String(driveId || '')],
      );
    },
    async getAsset(assetId) {
      const rows = await query(`SELECT * FROM hydra_assets WHERE id = ? LIMIT 1`, [String(assetId || '')]);
      return rows[0] || null;
    },
  };
}
