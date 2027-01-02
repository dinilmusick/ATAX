import {
  TERRA_BURROW_ACTIONS,
  TERRA_BURROW_LINK_MODES,
  TERRA_PROVIDER_CATALOG,
  TERRA_SHARD_CATEGORIES,
  calculateBurrowUsage,
  mapVaultProviderToTerraProviders,
  normalizeTerraSlug,
  validateBurrowCapabilityLinkInput,
  validateBurrowInput,
  validateTerraShardInput,
  type TerraBurrowAction,
  type TerraBurrowCapabilityLink,
  type TerraBurrowLinkMode,
  type TerraBurrowRecord,
  type TerraBurrowStatus,
  type TerraShardCategory,
  type TerraShardRecord,
} from '../../../shared/elements/terra/contract.mjs';
import { createSubstrateService } from '../../supabaseSubstrate.ts';
import { createVaultService } from '../../supabaseVault.ts';

export class TerraServiceError extends Error {
  status: number;
  code: string;
  constructor(message: string, status = 400, code = 'TERRA_ERROR') {
    super(message);
    this.name = 'TerraServiceError';
    this.status = status;
    this.code = code;
  }
}

export interface TerraAccountCandidate {
  id: string;
  source: 'vault' | 'remote_worker';
  vaultProvider: string;
  terraProvider: string;
  providerLabel: string;
  category: TerraShardCategory;
  alias: string;
  enabled: boolean;
  supportsDualUse: boolean;
  remoteWorkerId?: string | null;
  online?: boolean;
  status?: string;
  quotaUsed?: number | null;
  quotaTotal?: number | null;
  quotaUnit?: string | null;
}

export interface TerraRepository {
  listBurrows(ownerKey: string): Promise<TerraBurrowRecord[]>;
  getBurrow(id: string): Promise<TerraBurrowRecord | null>;
  upsertBurrow(
    burrow: Omit<TerraBurrowRecord, 'shards' | 'linkedCapabilities' | 'usage'>
  ): Promise<Omit<TerraBurrowRecord, 'shards' | 'linkedCapabilities' | 'usage'>>;
  deleteBurrow(id: string): Promise<boolean>;
  listShardsForBurrow(burrowId: string): Promise<TerraShardRecord[]>;
  upsertShard(shard: TerraShardRecord): Promise<TerraShardRecord>;
  deleteShard(id: string): Promise<boolean>;
  listCapabilitiesForBurrow(burrowId: string): Promise<TerraBurrowCapabilityLink[]>;
  linkCapability(link: TerraBurrowCapabilityLink): Promise<TerraBurrowCapabilityLink>;
  unlinkCapability(burrowId: string, capabilityId: string): Promise<boolean>;
}

function makeId(prefix: string): string {
  const rand = typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
    ? crypto.randomUUID().replace(/-/g, '').slice(0, 14)
    : `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
  return `${prefix}_${rand}`;
}

function mapBurrowRow(row: Record<string, any>): Omit<TerraBurrowRecord, 'shards' | 'linkedCapabilities' | 'usage'> {
  return {
    id: String(row.id),
    ownerKey: String(row.owner_key || 'default'),
    slug: String(row.slug || ''),
    name: String(row.name || ''),
    description: String(row.description || ''),
    appUrl: row.app_url ? String(row.app_url) : null,
    uiEnabled: row.ui_enabled !== false,
    coreRepoUrl: row.core_repo_url ? String(row.core_repo_url) : null,
    furnaceId: row.furnace_id ? String(row.furnace_id) : null,
    status: (row.status || 'active') as TerraBurrowStatus,
    healthStatus: (row.health_status || 'unknown') as TerraBurrowRecord['healthStatus'],
    lastDeployedAt: row.last_deployed_at ? String(row.last_deployed_at) : null,
    controls:
      row.controls && typeof row.controls === 'object'
        ? row.controls
        : { canRedeploy: true, canRestart: true, canPause: true, canOpenUi: true },
    metadata: (row.metadata && typeof row.metadata === 'object' ? row.metadata : {}) as Record<string, unknown>,
    createdAt: row.created_at ? String(row.created_at) : undefined,
    updatedAt: row.updated_at ? String(row.updated_at) : undefined,
  };
}

function mapShardRow(row: Record<string, any>): TerraShardRecord {
  return {
    id: String(row.id),
    burrowId: String(row.burrow_id),
    category: row.category as TerraShardCategory,
    provider: String(row.provider),
    providerAccountId: row.provider_account_id ? String(row.provider_account_id) : null,
    remoteWorkerId: row.remote_worker_id ? String(row.remote_worker_id) : null,
    label: String(row.label || ''),
    region: row.region ? String(row.region) : null,
    enabled: row.enabled !== false,
    quotaUsed: row.quota_used == null ? null : Number(row.quota_used),
    quotaTotal: row.quota_total == null ? null : Number(row.quota_total),
    quotaUnit: row.quota_unit ? String(row.quota_unit) : null,
    healthStatus: (row.health_status || 'healthy') as TerraShardRecord['healthStatus'],
    metadata: (row.metadata && typeof row.metadata === 'object' ? row.metadata : {}) as Record<string, unknown>,
    createdAt: row.created_at ? String(row.created_at) : undefined,
    updatedAt: row.updated_at ? String(row.updated_at) : undefined,
  };
}

function mapCapabilityLinkRow(row: Record<string, any>): TerraBurrowCapabilityLink {
  return {
    id: String(row.id),
    burrowId: String(row.burrow_id),
    capabilityId: String(row.capability_id),
    capabilitySlug: String(row.capability_slug || ''),
    capabilityName: String(row.capability_name || ''),
    linkMode: (row.link_mode || 'endpoint') as TerraBurrowLinkMode,
    endpointPath: String(row.endpoint_path || ''),
    metadata: (row.metadata && typeof row.metadata === 'object' ? row.metadata : {}) as Record<string, unknown>,
    createdAt: row.created_at ? String(row.created_at) : undefined,
  };
}

export class InMemoryTerraRepository implements TerraRepository {
  private burrows = new Map<string, Omit<TerraBurrowRecord, 'shards' | 'linkedCapabilities' | 'usage'>>();
  private shards = new Map<string, TerraShardRecord>();
  private links = new Map<string, TerraBurrowCapabilityLink>();

  async listBurrows(ownerKey: string): Promise<TerraBurrowRecord[]> {
    const items = [...this.burrows.values()]
      .filter((b) => b.ownerKey === ownerKey)
      .sort((a, b) => String(b.updatedAt || '').localeCompare(String(a.updatedAt || '')));
    return items.map((b) => {
      const shards = [...this.shards.values()].filter((s) => s.burrowId === b.id);
      const linkedCapabilities = [...this.links.values()].filter((l) => l.burrowId === b.id);
      return { ...b, shards, linkedCapabilities, usage: calculateBurrowUsage(shards) };
    });
  }

  async getBurrow(id: string): Promise<TerraBurrowRecord | null> {
    const b = this.burrows.get(id);
    if (!b) return null;
    const shards = [...this.shards.values()].filter((s) => s.burrowId === id);
    const linkedCapabilities = [...this.links.values()].filter((l) => l.burrowId === id);
    return { ...b, shards, linkedCapabilities, usage: calculateBurrowUsage(shards) };
  }

  async upsertBurrow(burrow: Omit<TerraBurrowRecord, 'shards' | 'linkedCapabilities' | 'usage'>) {
    const now = new Date().toISOString();
    const record = { ...burrow, createdAt: burrow.createdAt || now, updatedAt: now };
    this.burrows.set(record.id, record);
    return record;
  }

  async deleteBurrow(id: string): Promise<boolean> {
    const existed = this.burrows.delete(id);
    for (const [sid, s] of this.shards.entries()) {
      if (s.burrowId === id) this.shards.delete(sid);
    }
    for (const [lid, l] of this.links.entries()) {
      if (l.burrowId === id) this.links.delete(lid);
    }
    return existed;
  }

  async listShardsForBurrow(burrowId: string): Promise<TerraShardRecord[]> {
    return [...this.shards.values()].filter((s) => s.burrowId === burrowId);
  }

  async upsertShard(shard: TerraShardRecord): Promise<TerraShardRecord> {
    const now = new Date().toISOString();
    const record = { ...shard, createdAt: shard.createdAt || now, updatedAt: now };
    this.shards.set(record.id, record);
    return record;
  }

  async deleteShard(id: string): Promise<boolean> {
    return this.shards.delete(id);
  }

  async listCapabilitiesForBurrow(burrowId: string): Promise<TerraBurrowCapabilityLink[]> {
    return [...this.links.values()].filter((l) => l.burrowId === burrowId);
  }

  async linkCapability(link: TerraBurrowCapabilityLink): Promise<TerraBurrowCapabilityLink> {
    for (const [k, existing] of this.links.entries()) {
      if (existing.burrowId === link.burrowId && existing.capabilityId === link.capabilityId) {
        const updated = { ...existing, ...link, id: existing.id };
        this.links.set(k, updated);
        return updated;
      }
    }
    const record = { ...link, createdAt: link.createdAt || new Date().toISOString() };
    this.links.set(record.id, record);
    return record;
  }

  async unlinkCapability(burrowId: string, capabilityId: string): Promise<boolean> {
    for (const [k, existing] of this.links.entries()) {
      if (existing.burrowId === burrowId && existing.capabilityId === capabilityId) {
        this.links.delete(k);
        return true;
      }
    }
    return false;
  }
}

export class SupabaseTerraRepository implements TerraRepository {
  private url: string;
  private serviceKey: string;

  constructor(url: string, serviceKey: string) {
    this.url = url.replace(/\/+$/, '');
    this.serviceKey = serviceKey;
  }

  private async rest<T>(path: string, init: RequestInit = {}): Promise<T> {
    const res = await fetch(`${this.url}/rest/v1/${path}`, {
      ...init,
      headers: {
        apikey: this.serviceKey,
        Authorization: `Bearer ${this.serviceKey}`,
        'Content-Type': 'application/json',
        Prefer: 'return=representation',
        ...(init.headers || {}),
      },
    });
    if (!res.ok) {
      const text = await res.text().catch(() => '');
      throw new TerraServiceError(`Supabase Terra query failed (${res.status}): ${text.slice(0, 200)}`, 502, 'SUPABASE_ERROR');
    }
    if (res.status === 204) return [] as unknown as T;
    return (await res.json()) as T;
  }

  async listBurrows(ownerKey: string): Promise<TerraBurrowRecord[]> {
    const [burrowRows, shardRows, linkRows] = await Promise.all([
      this.rest<Record<string, any>[]>(
        `terra_burrows?owner_key=eq.${encodeURIComponent(ownerKey)}&order=updated_at.desc`
      ),
      this.rest<Record<string, any>[]>(`terra_shards?order=created_at.asc`),
      this.rest<Record<string, any>[]>(`terra_burrow_capabilities?order=created_at.asc`),
    ]);

    const shardsByBurrow = new Map<string, TerraShardRecord[]>();
    for (const row of shardRows) {
      const shard = mapShardRow(row);
      const list = shardsByBurrow.get(shard.burrowId) || [];
      list.push(shard);
      shardsByBurrow.set(shard.burrowId, list);
    }

    const linksByBurrow = new Map<string, TerraBurrowCapabilityLink[]>();
    for (const row of linkRows) {
      const link = mapCapabilityLinkRow(row);
      const list = linksByBurrow.get(link.burrowId) || [];
      list.push(link);
      linksByBurrow.set(link.burrowId, list);
    }

    return burrowRows.map((row) => {
      const base = mapBurrowRow(row);
      const shards = shardsByBurrow.get(base.id) || [];
      const linkedCapabilities = linksByBurrow.get(base.id) || [];
      return { ...base, shards, linkedCapabilities, usage: calculateBurrowUsage(shards) };
    });
  }

  async getBurrow(id: string): Promise<TerraBurrowRecord | null> {
    const rows = await this.rest<Record<string, any>[]>(`terra_burrows?id=eq.${encodeURIComponent(id)}&limit=1`);
    if (!rows.length) return null;
    const [shards, linkedCapabilities] = await Promise.all([
      this.listShardsForBurrow(id),
      this.listCapabilitiesForBurrow(id),
    ]);
    return { ...mapBurrowRow(rows[0]), shards, linkedCapabilities, usage: calculateBurrowUsage(shards) };
  }

  async upsertBurrow(burrow: Omit<TerraBurrowRecord, 'shards' | 'linkedCapabilities' | 'usage'>) {
    const now = new Date().toISOString();
    const payload = {
      id: burrow.id,
      owner_key: burrow.ownerKey,
      slug: burrow.slug,
      name: burrow.name,
      description: burrow.description,
      app_url: burrow.appUrl,
      ui_enabled: burrow.uiEnabled,
      core_repo_url: burrow.coreRepoUrl,
      furnace_id: burrow.furnaceId,
      status: burrow.status,
      health_status: burrow.healthStatus,
      last_deployed_at: burrow.lastDeployedAt,
      controls: burrow.controls || { canRedeploy: true, canRestart: true, canPause: true, canOpenUi: true },
      metadata: burrow.metadata || {},
      updated_at: now,
    };
    const rows = await this.rest<Record<string, any>[]>(`terra_burrows?on_conflict=id`, {
      method: 'POST',
      headers: { Prefer: 'resolution=merge-duplicates,return=representation' },
      body: JSON.stringify(payload),
    });
    return mapBurrowRow(rows[0] || payload);
  }

  async deleteBurrow(id: string): Promise<boolean> {
    const rows = await this.rest<Record<string, any>[]>(`terra_burrows?id=eq.${encodeURIComponent(id)}`, {
      method: 'DELETE',
    });
    return rows.length > 0;
  }

  async listShardsForBurrow(burrowId: string): Promise<TerraShardRecord[]> {
    const rows = await this.rest<Record<string, any>[]>(
      `terra_shards?burrow_id=eq.${encodeURIComponent(burrowId)}&order=created_at.asc`
    );
    return rows.map(mapShardRow);
  }

  async upsertShard(shard: TerraShardRecord): Promise<TerraShardRecord> {
    const now = new Date().toISOString();
    const payload = {
      id: shard.id,
      burrow_id: shard.burrowId,
      category: shard.category,
      provider: shard.provider,
      provider_account_id: shard.providerAccountId,
      remote_worker_id: shard.remoteWorkerId,
      label: shard.label,
      region: shard.region,
      enabled: shard.enabled,
      quota_used: shard.quotaUsed,
      quota_total: shard.quotaTotal,
      quota_unit: shard.quotaUnit,
      health_status: shard.healthStatus,
      metadata: shard.metadata || {},
      updated_at: now,
    };
    const rows = await this.rest<Record<string, any>[]>(`terra_shards?on_conflict=id`, {
      method: 'POST',
      headers: { Prefer: 'resolution=merge-duplicates,return=representation' },
      body: JSON.stringify(payload),
    });
    return mapShardRow(rows[0] || payload);
  }

  async deleteShard(id: string): Promise<boolean> {
    const rows = await this.rest<Record<string, any>[]>(`terra_shards?id=eq.${encodeURIComponent(id)}`, {
      method: 'DELETE',
    });
    return rows.length > 0;
  }

  async listCapabilitiesForBurrow(burrowId: string): Promise<TerraBurrowCapabilityLink[]> {
    const rows = await this.rest<Record<string, any>[]>(
      `terra_burrow_capabilities?burrow_id=eq.${encodeURIComponent(burrowId)}&order=created_at.asc`
    );
    return rows.map(mapCapabilityLinkRow);
  }

  async linkCapability(link: TerraBurrowCapabilityLink): Promise<TerraBurrowCapabilityLink> {
    const payload = {
      id: link.id,
      burrow_id: link.burrowId,
      capability_id: link.capabilityId,
      capability_slug: link.capabilitySlug,
      capability_name: link.capabilityName,
      link_mode: link.linkMode,
      endpoint_path: link.endpointPath,
      metadata: link.metadata || {},
    };
    const rows = await this.rest<Record<string, any>[]>(
      `terra_burrow_capabilities?on_conflict=burrow_id,capability_id`,
      {
        method: 'POST',
        headers: { Prefer: 'resolution=merge-duplicates,return=representation' },
        body: JSON.stringify(payload),
      }
    );
    return mapCapabilityLinkRow(rows[0] || payload);
  }

  async unlinkCapability(burrowId: string, capabilityId: string): Promise<boolean> {
    const rows = await this.rest<Record<string, any>[]>(
      `terra_burrow_capabilities?burrow_id=eq.${encodeURIComponent(burrowId)}&capability_id=eq.${encodeURIComponent(capabilityId)}`,
      { method: 'DELETE' }
    );
    return rows.length > 0;
  }
}

export interface TerraServiceDeps {
  repo: TerraRepository;
  env?: Record<string, string | undefined>;
  listConsolidatedAccounts?: () => Promise<TerraAccountCandidate[]>;
  fetcher?: typeof fetch;
}

export interface TerraBurrowExecResult {
  ok: boolean;
  command: string;
  exitCode: number;
  output: string;
  stdout: string;
  stderr: string;
  statusCode: number | null;
  latencyMs: number;
  truncated?: boolean;
  executedAt: string;
  burrow: TerraBurrowRecord;
}

const TERRA_EXEC_TIMEOUT_MS = 8000;
const TERRA_EXEC_MAX_BYTES = 8192;
const TERRA_ACTIVITY_LIMIT = 30;

function parseCurlCommand(raw: string): { method: string; target: string; body: string | null } | null {
  const rest = raw.replace(/^curl\s+/i, '').trim();
  if (!rest) return null;
  let method = 'GET';
  let body: string | null = null;
  let target = '';

  const tokens: string[] = [];
  const tokenRegex = /"([^"\\]*(?:\\.[^"\\]*)*)"|'([^'\\]*(?:\\.[^'\\]*)*)'|(\S+)/g;
  let match: RegExpExecArray | null;
  while ((match = tokenRegex.exec(rest)) !== null) {
    tokens.push(match[1] ?? match[2] ?? match[3] ?? '');
  }

  for (let i = 0; i < tokens.length; i++) {
    const tok = tokens[i];
    if ((tok === '-X' || tok === '--request') && i + 1 < tokens.length) {
      method = tokens[++i].toUpperCase();
    } else if ((tok === '-d' || tok === '--data' || tok === '--data-raw') && i + 1 < tokens.length) {
      body = tokens[++i];
      if (method === 'GET') method = 'POST';
    } else if (tok === '-H' || tok === '--header') {
      i++; // Skip custom headers to prevent arbitrary header injection
    } else if (!tok.startsWith('-') && !target) {
      target = tok;
    }
  }
  if (!target) return null;
  return { method, target, body };
}

export class TerraService {
  private repo: TerraRepository;
  private env: Record<string, string | undefined>;
  private customAccountsLoader?: () => Promise<TerraAccountCandidate[]>;
  private fetcher: typeof fetch;

  constructor(deps: TerraServiceDeps) {
    this.repo = deps.repo;
    this.env = deps.env || {};
    this.customAccountsLoader = deps.listConsolidatedAccounts;
    this.fetcher =
      deps.fetcher && deps.fetcher !== globalThis.fetch
        ? deps.fetcher
        : (input, init) => globalThis.fetch(input, init);
  }

  async listConsolidatedAccounts(): Promise<TerraAccountCandidate[]> {
    if (this.customAccountsLoader) return this.customAccountsLoader();
    const results: TerraAccountCandidate[] = [];

    try {
      const vault = createVaultService(this.env);
      const vaultAccounts = await vault.listAccounts();
      for (const acc of vaultAccounts || []) {
        const provider = String((acc as any).provider || '').trim().toLowerCase();
        const specs = mapVaultProviderToTerraProviders(provider);
        for (const spec of specs) {
          results.push({
            id: `${(acc as any).id}:${spec.id}`,
            source: 'vault',
            vaultProvider: provider,
            terraProvider: spec.id,
            providerLabel: spec.label,
            category: spec.category,
            alias: String((acc as any).alias || (acc as any).id || spec.label),
            enabled: (acc as any).enabled !== false,
            supportsDualUse: spec.supportsDualUse,
            quotaUnit: spec.defaultUnit,
          });
        }
      }
    } catch {
      // Vault unavailable in offline/test mode.
    }

    try {
      const substrate = createSubstrateService(this.env);
      const remoteData = await substrate.getLocalComputeEnvironments();
      const workers = Array.isArray((remoteData as any)?.workers) ? (remoteData as any).workers : [];
      for (const w of workers) {
        results.push({
          id: `remote:${w.worker_id}`,
          source: 'remote_worker',
          vaultProvider: 'atax_remote',
          terraProvider: 'atax_remote',
          providerLabel: 'ATAX Remote Host',
          category: 'worker',
          alias: String(w.display_name || w.hostname || w.worker_id),
          enabled: true,
          supportsDualUse: true,
          remoteWorkerId: String(w.worker_id),
          online: Boolean(w.online),
          status: String(w.status || (w.online ? 'idle' : 'offline')),
          quotaUsed: w.status === 'busy' || w.current_job_id ? 1 : 0,
          quotaTotal: 1,
          quotaUnit: 'slots',
        });
      }
    } catch {
      // Remote workers unavailable in offline/test mode.
    }

    return results;
  }

  async getOverview(ownerKey = 'default') {
    const [burrows, accounts] = await Promise.all([
      this.repo.listBurrows(ownerKey),
      this.listConsolidatedAccounts(),
    ]);
    const allShards = burrows.flatMap((b) => b.shards);
    const totalLinkedCapabilities = burrows.reduce((sum, b) => sum + b.linkedCapabilities.length, 0);
    const aggregateUsage = calculateBurrowUsage(allShards);
    return {
      element: 'terra',
      unitName: 'Burrow',
      categories: TERRA_SHARD_CATEGORIES,
      linkModes: TERRA_BURROW_LINK_MODES,
      actions: TERRA_BURROW_ACTIONS,
      providerCatalog: TERRA_PROVIDER_CATALOG,
      burrows,
      accounts,
      summary: {
        burrowCount: burrows.length,
        linkedCapabilityCount: totalLinkedCapabilities,
        ...aggregateUsage,
        availableAccountCount: accounts.length,
      },
      fetchedAt: new Date().toISOString(),
    };
  }

  async createBurrow(input: Record<string, any>, ownerKey = 'default'): Promise<TerraBurrowRecord> {
    const check = validateBurrowInput(input);
    if (!check.ok) throw new TerraServiceError(check.errors.join(' '), 400, 'INVALID_BURROW');

    const name = String(input.name).trim();
    const id = String(input.id || makeId('burrow'));
    const slug = normalizeTerraSlug(input.slug || name, id);
    const saved = await this.repo.upsertBurrow({
      id,
      ownerKey,
      slug,
      name,
      description: String(input.description || '').trim(),
      appUrl: input.appUrl ? String(input.appUrl).trim() : null,
      uiEnabled: input.uiEnabled !== false,
      coreRepoUrl: input.coreRepoUrl ? String(input.coreRepoUrl).trim() : null,
      furnaceId: input.furnaceId ? String(input.furnaceId).trim() : null,
      status: (String(input.status || 'active').trim().toLowerCase()) as TerraBurrowStatus,
      healthStatus: (input.healthStatus || (input.appUrl ? 'healthy' : 'unknown')) as TerraBurrowRecord['healthStatus'],
      lastDeployedAt: input.lastDeployedAt ? String(input.lastDeployedAt) : new Date().toISOString(),
      controls:
        input.controls && typeof input.controls === 'object'
          ? input.controls
          : { canRedeploy: true, canRestart: true, canPause: true, canOpenUi: true },
      metadata: (input.metadata && typeof input.metadata === 'object' ? input.metadata : {}) as Record<string, unknown>,
    });

    return { ...saved, shards: [], linkedCapabilities: [], usage: calculateBurrowUsage([]) };
  }

  async updateBurrow(id: string, patch: Record<string, any>): Promise<TerraBurrowRecord> {
    const existing = await this.repo.getBurrow(id);
    if (!existing) throw new TerraServiceError(`Burrow "${id}" not found.`, 404, 'BURROW_NOT_FOUND');

    const nextName = patch.name !== undefined ? String(patch.name).trim() : existing.name;
    const nextStatus = patch.status !== undefined ? String(patch.status).trim().toLowerCase() : existing.status;
    const nextUrl = patch.appUrl !== undefined ? (patch.appUrl ? String(patch.appUrl).trim() : null) : existing.appUrl;
    const check = validateBurrowInput({ name: nextName, status: nextStatus, appUrl: nextUrl || '' });
    if (!check.ok) throw new TerraServiceError(check.errors.join(' '), 400, 'INVALID_BURROW');

    const saved = await this.repo.upsertBurrow({
      id: existing.id,
      ownerKey: existing.ownerKey,
      slug: patch.slug !== undefined ? normalizeTerraSlug(patch.slug, existing.slug) : existing.slug,
      name: nextName,
      description: patch.description !== undefined ? String(patch.description).trim() : existing.description,
      appUrl: nextUrl,
      uiEnabled: patch.uiEnabled !== undefined ? Boolean(patch.uiEnabled) : existing.uiEnabled,
      coreRepoUrl:
        patch.coreRepoUrl !== undefined
          ? (patch.coreRepoUrl ? String(patch.coreRepoUrl).trim() : null)
          : existing.coreRepoUrl,
      furnaceId:
        patch.furnaceId !== undefined
          ? (patch.furnaceId ? String(patch.furnaceId).trim() : null)
          : existing.furnaceId,
      status: nextStatus as TerraBurrowStatus,
      healthStatus: (patch.healthStatus || existing.healthStatus) as TerraBurrowRecord['healthStatus'],
      lastDeployedAt: patch.lastDeployedAt !== undefined ? patch.lastDeployedAt : existing.lastDeployedAt,
      controls: patch.controls && typeof patch.controls === 'object' ? patch.controls : existing.controls,
      metadata: patch.metadata && typeof patch.metadata === 'object' ? patch.metadata : existing.metadata,
      createdAt: existing.createdAt,
    });

    const [shards, linkedCapabilities] = await Promise.all([
      this.repo.listShardsForBurrow(id),
      this.repo.listCapabilitiesForBurrow(id),
    ]);
    return { ...saved, shards, linkedCapabilities, usage: calculateBurrowUsage(shards) };
  }

  async deleteBurrow(id: string): Promise<{ deleted: boolean; id: string }> {
    const deleted = await this.repo.deleteBurrow(id);
    if (!deleted) throw new TerraServiceError(`Burrow "${id}" not found.`, 404, 'BURROW_NOT_FOUND');
    return { deleted: true, id };
  }

  async addShard(burrowId: string, input: Record<string, any>): Promise<TerraShardRecord> {
    const burrow = await this.repo.getBurrow(burrowId);
    if (!burrow) throw new TerraServiceError(`Burrow "${burrowId}" not found.`, 404, 'BURROW_NOT_FOUND');

    const check = validateTerraShardInput(input);
    if (!check.ok || !check.normalizedProvider) {
      throw new TerraServiceError(check.errors.join(' '), 400, 'INVALID_TERRA_SHARD');
    }

    const spec = TERRA_PROVIDER_CATALOG[check.normalizedProvider];
    const shard: TerraShardRecord = {
      id: String(input.id || makeId('tshard')),
      burrowId,
      category: String(input.category).trim().toLowerCase() as TerraShardCategory,
      provider: check.normalizedProvider,
      providerAccountId: input.providerAccountId ? String(input.providerAccountId).trim() : null,
      remoteWorkerId: input.remoteWorkerId ? String(input.remoteWorkerId).trim() : null,
      label: String(input.label || spec.label).trim(),
      region: input.region ? String(input.region).trim() : null,
      enabled: input.enabled !== false,
      quotaUsed: input.quotaUsed == null ? null : Number(input.quotaUsed),
      quotaTotal: input.quotaTotal == null ? null : Number(input.quotaTotal),
      quotaUnit: input.quotaUnit ? String(input.quotaUnit) : spec.defaultUnit,
      healthStatus: (input.healthStatus || 'healthy') as TerraShardRecord['healthStatus'],
      metadata: (input.metadata && typeof input.metadata === 'object' ? input.metadata : {}) as Record<string, unknown>,
    };

    return this.repo.upsertShard(shard);
  }

  async deleteShard(shardId: string): Promise<{ deleted: boolean; id: string }> {
    const deleted = await this.repo.deleteShard(shardId);
    if (!deleted) throw new TerraServiceError(`Terra shard "${shardId}" not found.`, 404, 'SHARD_NOT_FOUND');
    return { deleted: true, id: shardId };
  }

  async linkCapability(burrowId: string, input: Record<string, any>): Promise<TerraBurrowCapabilityLink> {
    const burrow = await this.repo.getBurrow(burrowId);
    if (!burrow) throw new TerraServiceError(`Burrow "${burrowId}" not found.`, 404, 'BURROW_NOT_FOUND');

    const check = validateBurrowCapabilityLinkInput(input);
    if (!check.ok) throw new TerraServiceError(check.errors.join(' '), 400, 'INVALID_CAPABILITY_LINK');

    return this.repo.linkCapability({
      id: String(input.id || makeId('bcap')),
      burrowId,
      capabilityId: check.capabilityId,
      capabilitySlug: String(input.capabilitySlug || input.capability_slug || check.capabilityId).trim(),
      capabilityName: String(input.capabilityName || input.capability_name || check.capabilityId).trim(),
      linkMode: check.linkMode,
      endpointPath: String(input.endpointPath || input.endpoint_path || '').trim(),
      metadata: (input.metadata && typeof input.metadata === 'object' ? input.metadata : {}) as Record<string, unknown>,
    });
  }

  async unlinkCapability(burrowId: string, capabilityId: string): Promise<{ unlinked: boolean; burrowId: string; capabilityId: string }> {
    const removed = await this.repo.unlinkCapability(burrowId, capabilityId);
    if (!removed) throw new TerraServiceError(`Capability link "${capabilityId}" not found on burrow "${burrowId}".`, 404, 'LINK_NOT_FOUND');
    return { unlinked: true, burrowId, capabilityId };
  }

  async performAction(burrowId: string, actionRaw: string): Promise<{ action: TerraBurrowAction; burrow: TerraBurrowRecord; checkedAt: string }> {
    const action = String(actionRaw || '').trim().toLowerCase() as TerraBurrowAction;
    if (!TERRA_BURROW_ACTIONS.includes(action)) {
      throw new TerraServiceError(`Unsupported Burrow action "${actionRaw}".`, 400, 'INVALID_ACTION');
    }
    const existing = await this.repo.getBurrow(burrowId);
    if (!existing) throw new TerraServiceError(`Burrow "${burrowId}" not found.`, 404, 'BURROW_NOT_FOUND');

    const now = new Date().toISOString();
    let nextStatus = existing.status;
    let nextHealth = existing.healthStatus;
    let lastDeployedAt = existing.lastDeployedAt;

    if (action === 'pause') {
      nextStatus = 'paused';
    } else if (action === 'resume' || action === 'restart') {
      nextStatus = 'active';
      nextHealth = 'healthy';
    } else if (action === 'redeploy') {
      nextStatus = 'active';
      nextHealth = 'healthy';
      lastDeployedAt = now;
    } else if (action === 'health_check') {
      if (!existing.appUrl) {
        nextHealth = 'unknown';
      } else {
        const probeStart = Date.now();
        let probeMeta: Record<string, unknown> = { url: existing.appUrl, checkedAt: now };
        try {
          const signal = typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function'
            ? AbortSignal.timeout(5000)
            : undefined;
          const res = await this.fetcher(existing.appUrl, { method: 'GET', redirect: 'follow', signal });
          const latencyMs = Date.now() - probeStart;
          nextHealth = res.ok ? 'healthy' : 'degraded';
          probeMeta = { url: existing.appUrl, ok: res.ok, status: res.status, latencyMs, checkedAt: now };
        } catch (err: any) {
          const latencyMs = Date.now() - probeStart;
          nextHealth = 'offline';
          probeMeta = {
            url: existing.appUrl,
            ok: false,
            status: null,
            latencyMs,
            error: err instanceof Error ? err.message : String(err || 'Health check failed'),
            checkedAt: now,
          };
        }
        const updated = await this.updateBurrow(burrowId, {
          status: nextStatus,
          healthStatus: nextHealth,
          lastDeployedAt,
          metadata: { ...(existing.metadata || {}), lastAction: action, lastActionAt: now, lastHealthCheck: probeMeta },
        });
        return { action, burrow: updated, checkedAt: now };
      }
    }

    const updated = await this.updateBurrow(burrowId, {
      status: nextStatus,
      healthStatus: nextHealth,
      lastDeployedAt,
      metadata: { ...(existing.metadata || {}), lastAction: action, lastActionAt: now },
    });
    return { action, burrow: updated, checkedAt: now };
  }

  async execCommand(burrowId: string, commandRaw: string): Promise<TerraBurrowExecResult> {
    const command = String(commandRaw || '').trim();
    if (!command) {
      throw new TerraServiceError('Command is required.', 400, 'EMPTY_COMMAND');
    }
    const existing = await this.repo.getBurrow(burrowId);
    if (!existing) throw new TerraServiceError(`Burrow "${burrowId}" not found.`, 404, 'BURROW_NOT_FOUND');

    const start = Date.now();
    const executedAt = new Date().toISOString();
    const lower = command.toLowerCase();

    let ok = true;
    let exitCode = 0;
    let output = '';
    let statusCode: number | null = null;
    let truncated = false;
    let latestBurrow: TerraBurrowRecord | null = null;

    if (lower === 'help' || lower === '?') {
      output = [
        `Burrow CLI — ${existing.name} (${existing.slug})`,
        'Available commands:',
        '  status | info                   Show Burrow state, endpoint, shards & capabilities',
        '  links                           Show authoritative Frontend URL, API endpoints & Source Repo',
        '  health | ping                   Run a live HTTP health check against this Burrow',
        '  redeploy | restart              Trigger Burrow lifecycle control',
        '  pause | resume                  Pause or resume this Burrow',
        '  GET|POST|PUT|PATCH|DELETE <path> [json]',
        '                                  Send an HTTP request pinned to this Burrow origin',
        '  curl [-X METHOD] <path> [-d body]',
        '                                  curl-style HTTP request pinned to this Burrow origin',
        '  clear                           Clear local terminal buffer',
      ].join('\n');
    } else if (lower === 'links') {
      const linkedCapabilities = await this.repo.listCapabilitiesForBurrow(burrowId);
      const endpointLines = linkedCapabilities.map((c) => {
        const epPath = c.endpointPath || '';
        const fullUrl =
          existing.appUrl && epPath
            ? `${existing.appUrl.replace(/\/+$/, '')}/${epPath.replace(/^\/+/, '')}`
            : epPath || '(no path configured)';
        return `  - ${c.capabilityName || c.capabilitySlug || c.capabilityId} [${c.linkMode}]: ${fullUrl}`;
      });
      output = [
        `Access & Links — ${existing.name} (${existing.slug})`,
        `Frontend App URL: ${existing.uiEnabled && existing.appUrl ? existing.appUrl : existing.appUrl ? `${existing.appUrl} (UI disabled)` : '(none configured)'}`,
        `Service Origin:   ${existing.appUrl || '(none configured)'}`,
        `Source Repo:      ${existing.coreRepoUrl || '(none configured)'}`,
        `API Endpoints (${linkedCapabilities.length}):`,
        ...(endpointLines.length > 0 ? endpointLines : ['  (none linked)']),
      ].join('\n');
    } else if (lower === 'status' || lower === 'info') {
      const [shards, linkedCapabilities] = await Promise.all([
        this.repo.listShardsForBurrow(burrowId),
        this.repo.listCapabilitiesForBurrow(burrowId),
      ]);
      output = [
        `Burrow:       ${existing.name} (${existing.slug})`,
        `Mode:         ${existing.uiEnabled ? 'Frontend UI' : 'Backend Service / CLI'}`,
        `Status:       ${existing.status} (health: ${existing.healthStatus})`,
        `Endpoint:     ${existing.appUrl || '(none configured)'}`,
        `Core Repo:    ${existing.coreRepoUrl || '(none)'}`,
        `Last Deploy:  ${existing.lastDeployedAt || 'unknown'}`,
        `Shards:       ${shards.length} (${shards.map((s) => `${s.category}:${s.provider}`).join(', ') || 'none'})`,
        `Capabilities: ${linkedCapabilities.length} (${linkedCapabilities.map((c) => c.capabilitySlug || c.capabilityId).join(', ') || 'none'})`,
      ].join('\n');
    } else if (lower === 'health' || lower === 'ping') {
      const res = await this.performAction(burrowId, 'health_check');
      latestBurrow = res.burrow;
      const probe = (res.burrow.metadata?.lastHealthCheck || {}) as Record<string, unknown>;
      statusCode = typeof probe.status === 'number' ? probe.status : null;
      ok = res.burrow.healthStatus === 'healthy';
      exitCode = ok ? 0 : 1;
      output = existing.appUrl
        ? [
            `Health check -> ${existing.appUrl}`,
            `Health:  ${res.burrow.healthStatus}`,
            `Status:  ${statusCode ?? 'unreachable'}`,
            `Latency: ${probe.latencyMs ?? Date.now() - start}ms`,
            ...(probe.error ? [`Error:   ${String(probe.error)}`] : []),
          ].join('\n')
        : 'No appUrl configured for this Burrow. Health status is unknown.';
    } else if (lower === 'redeploy' || lower === 'restart' || lower === 'pause' || lower === 'resume') {
      const res = await this.performAction(burrowId, lower);
      latestBurrow = res.burrow;
      output = `Action "${lower}" completed. Status: ${res.burrow.status} · Health: ${res.burrow.healthStatus}`;
    } else {
      let method: string | null = null;
      let target = '';
      let bodyText: string | null = null;

      const httpMatch = command.match(/^(GET|POST|PUT|PATCH|DELETE|HEAD)\s+(\S+)(?:\s+([\s\S]+))?$/i);
      if (httpMatch) {
        method = httpMatch[1].toUpperCase();
        target = httpMatch[2];
        bodyText = httpMatch[3] ? httpMatch[3].trim() : null;
      } else if (/^curl\s+/i.test(command)) {
        const parsed = parseCurlCommand(command);
        if (parsed) {
          method = parsed.method;
          target = parsed.target;
          bodyText = parsed.body;
        }
      }

      if (!method) {
        ok = false;
        exitCode = 127;
        output = `Unknown command "${command.split(/\s+/)[0]}". Type "help" for available commands.`;
      } else if (!existing.appUrl) {
        ok = false;
        exitCode = 1;
        output = 'Cannot execute HTTP command: this Burrow has no appUrl configured.';
      } else if (!['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD'].includes(method)) {
        ok = false;
        exitCode = 1;
        output = `Unsupported HTTP method "${method}". Allowed: GET, POST, PUT, PATCH, DELETE, HEAD.`;
      } else {
        let baseUrl: URL;
        let resolvedUrl: URL;
        try {
          baseUrl = new URL(existing.appUrl);
          resolvedUrl = new URL(target, baseUrl);
        } catch {
          ok = false;
          exitCode = 1;
          output = `Invalid target path or URL "${target}".`;
          baseUrl = new URL('https://invalid.local');
          resolvedUrl = new URL('https://mismatch.local');
        }

        if (exitCode === 0) {
          if (
            (resolvedUrl.protocol !== 'http:' && resolvedUrl.protocol !== 'https:') ||
            resolvedUrl.origin !== baseUrl.origin
          ) {
            ok = false;
            exitCode = 1;
            output = `Blocked: target URL must match this Burrow's origin (${baseUrl.origin}).`;
          } else {
            try {
              const headers: Record<string, string> = {
                Accept: 'application/json, text/plain, */*',
              };
              const init: RequestInit = {
                method,
                headers,
                redirect: 'manual',
                signal:
                  typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function'
                    ? AbortSignal.timeout(TERRA_EXEC_TIMEOUT_MS)
                    : undefined,
              };
              if (bodyText !== null && method !== 'GET' && method !== 'HEAD') {
                headers['Content-Type'] =
                  bodyText.startsWith('{') || bodyText.startsWith('[') ? 'application/json' : 'text/plain; charset=utf-8';
                init.body = bodyText;
              }
              const res = await this.fetcher(resolvedUrl.toString(), init);
              statusCode = res.status;
              ok = res.ok;
              exitCode = res.ok ? 0 : 1;
              let rawText = method === 'HEAD' ? '' : await res.text();
              if (rawText.length > TERRA_EXEC_MAX_BYTES) {
                rawText = rawText.slice(0, TERRA_EXEC_MAX_BYTES) + '\n... [output truncated at 8 KB]';
                truncated = true;
              } else {
                try {
                  const parsedJson = JSON.parse(rawText);
                  rawText = JSON.stringify(parsedJson, null, 2);
                } catch {
                  // Non-JSON response body; preserve raw text.
                }
              }
              output = [`HTTP ${res.status} ${res.statusText || ''}`.trim(), rawText].filter(Boolean).join('\n');
            } catch (err) {
              ok = false;
              exitCode = 1;
              output = `Request failed: ${err instanceof Error ? err.message : String(err)}`;
            }
          }
        }
      }
    }

    const latencyMs = Date.now() - start;
    const baseRecord = latestBurrow || existing;
    const prevLog = Array.isArray(baseRecord.metadata?.activityLog)
      ? (baseRecord.metadata.activityLog as Record<string, unknown>[])
      : [];
    const nextLog = [
      ...prevLog,
      {
        id: makeId('tlog'),
        timestamp: executedAt,
        kind: 'exec',
        command: command.slice(0, 200),
        ok,
        exitCode,
        statusCode,
        latencyMs,
      },
    ].slice(-TERRA_ACTIVITY_LIMIT);

    const updated = await this.updateBurrow(burrowId, {
      metadata: {
        ...(baseRecord.metadata || {}),
        lastExecAt: executedAt,
        activityLog: nextLog,
      },
    });

    const stdout = ok ? output : '';
    const stderr = ok ? '' : output;

    return {
      ok,
      command,
      exitCode,
      output,
      stdout,
      stderr,
      statusCode,
      latencyMs,
      ...(truncated ? { truncated: true } : {}),
      executedAt,
      burrow: updated,
    };
  }
}

export function createTerraServiceFromEnv(env: Record<string, string | undefined>): TerraService {
  const supabaseUrl = String(
    env.ATAX_SUPABASE_URL || env.SUPABASE_URL || env.VITE_SUPABASE_URL || ''
  ).trim();
  const serviceKey = String(
    env.ATAX_SUPABASE_SECRET_KEY || env.SUPABASE_SERVICE_ROLE_KEY || env.SUPABASE_SECRET_KEY || env.SUPABASE_KEY || ''
  ).trim();
  const repo: TerraRepository =
    supabaseUrl && serviceKey
      ? new SupabaseTerraRepository(supabaseUrl, serviceKey)
      : new InMemoryTerraRepository();
  return new TerraService({ repo, env });
}
