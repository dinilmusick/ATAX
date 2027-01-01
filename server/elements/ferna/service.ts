import {
import { createD1Fetch } from '../../../tools/atax-mcp/d1-ledger.mjs';
  FERNA_FMRL_POLICY,
  FERNA_PROVIDER_CATALOG,
  FERNA_SHARD_CATEGORIES,
  FERNA_STACK_PROFILES,
  calculateFurnaceUsage,
  mapVaultProviderToFernaProviders,
  normalizeFernaProvider,
  normalizeFernaSlug,
  validateFernaShardInput,
  validateFurnaceInput,
  type FernaFurnaceRecord,
  type FernaFurnaceStatus,
  type FernaShardCategory,
  type FernaShardRecord,
} from '../../../shared/elements/ferna/contract.mjs';
import { createSubstrateService } from '../../supabaseSubstrate.ts';
import { createVaultService } from '../../supabaseVault.ts';

export class FernaServiceError extends Error {
  status: number;
  code: string;
  constructor(message: string, status = 400, code = 'FERNA_ERROR') {
    super(message);
    this.name = 'FernaServiceError';
    this.status = status;
    this.code = code;
  }
}

export interface FernaAccountCandidate {
  id: string;
  source: 'vault' | 'remote_worker';
  vaultProvider: string;
  fernaProvider: string;
  providerLabel: string;
  category: FernaShardCategory;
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

export interface FernaRepository {
  listFurnaces(ownerKey: string): Promise<FernaFurnaceRecord[]>;
  getFurnace(id: string): Promise<FernaFurnaceRecord | null>;
  upsertFurnace(furnace: Omit<FernaFurnaceRecord, 'shards' | 'usage'>): Promise<Omit<FernaFurnaceRecord, 'shards' | 'usage'>>;
  deleteFurnace(id: string): Promise<boolean>;
  listShardsForFurnace(furnaceId: string): Promise<FernaShardRecord[]>;
  listAllShards(ownerKey: string): Promise<FernaShardRecord[]>;
  upsertShard(shard: FernaShardRecord): Promise<FernaShardRecord>;
  deleteShard(id: string): Promise<boolean>;
}

function makeId(prefix: string): string {
  const rand = typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
    ? crypto.randomUUID().replace(/-/g, '').slice(0, 14)
    : `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
  return `${prefix}_${rand}`;
}

function mapFurnaceRow(row: Record<string, any>): Omit<FernaFurnaceRecord, 'shards' | 'usage'> {
  return {
    id: String(row.id),
    ownerKey: String(row.owner_key || 'default'),
    slug: String(row.slug || ''),
    name: String(row.name || ''),
    description: String(row.description || ''),
    stackProfile: String(row.stack_profile || 'custom'),
    language: String(row.language || ''),
    framework: String(row.framework || ''),
    attachedRepoUrl: row.attached_repo_url ? String(row.attached_repo_url) : null,
    attachedRepoBranch: row.attached_repo_branch ? String(row.attached_repo_branch) : 'main',
    status: (row.status || 'ready') as FernaFurnaceStatus,
    metadata: (row.metadata && typeof row.metadata === 'object' ? row.metadata : {}) as Record<string, unknown>,
    createdAt: row.created_at ? String(row.created_at) : undefined,
    updatedAt: row.updated_at ? String(row.updated_at) : undefined,
  };
}

function mapShardRow(row: Record<string, any>): FernaShardRecord {
  return {
    id: String(row.id),
    furnaceId: String(row.furnace_id),
    category: row.category as FernaShardCategory,
    provider: String(row.provider),
    providerAccountId: row.provider_account_id ? String(row.provider_account_id) : null,
    remoteWorkerId: row.remote_worker_id ? String(row.remote_worker_id) : null,
    label: String(row.label || ''),
    enabled: row.enabled !== false,
    quotaUsed: row.quota_used == null ? null : Number(row.quota_used),
    quotaTotal: row.quota_total == null ? null : Number(row.quota_total),
    quotaUnit: row.quota_unit ? String(row.quota_unit) : null,
    healthStatus: (row.health_status || 'healthy') as FernaShardRecord['healthStatus'],
    metadata: (row.metadata && typeof row.metadata === 'object' ? row.metadata : {}) as Record<string, unknown>,
    createdAt: row.created_at ? String(row.created_at) : undefined,
    updatedAt: row.updated_at ? String(row.updated_at) : undefined,
  };
}

export class InMemoryFernaRepository implements FernaRepository {
  private furnaces = new Map<string, Omit<FernaFurnaceRecord, 'shards' | 'usage'>>();
  private shards = new Map<string, FernaShardRecord>();

  async listFurnaces(ownerKey: string): Promise<FernaFurnaceRecord[]> {
    const items = [...this.furnaces.values()]
      .filter((f) => f.ownerKey === ownerKey)
      .sort((a, b) => String(b.updatedAt || '').localeCompare(String(a.updatedAt || '')));
    return items.map((f) => {
      const shards = [...this.shards.values()].filter((s) => s.furnaceId === f.id);
      return { ...f, shards, usage: calculateFurnaceUsage(shards) };
    });
  }

  async getFurnace(id: string): Promise<FernaFurnaceRecord | null> {
    const f = this.furnaces.get(id);
    if (!f) return null;
    const shards = [...this.shards.values()].filter((s) => s.furnaceId === id);
    return { ...f, shards, usage: calculateFurnaceUsage(shards) };
  }

  async upsertFurnace(furnace: Omit<FernaFurnaceRecord, 'shards' | 'usage'>) {
    const now = new Date().toISOString();
    const record = { ...furnace, createdAt: furnace.createdAt || now, updatedAt: now };
    this.furnaces.set(record.id, record);
    return record;
  }

  async deleteFurnace(id: string): Promise<boolean> {
    const existed = this.furnaces.delete(id);
    for (const [sid, s] of this.shards.entries()) {
      if (s.furnaceId === id) this.shards.delete(sid);
    }
    return existed;
  }

  async listShardsForFurnace(furnaceId: string): Promise<FernaShardRecord[]> {
    return [...this.shards.values()].filter((s) => s.furnaceId === furnaceId);
  }

  async listAllShards(ownerKey: string): Promise<FernaShardRecord[]> {
    const ownedIds = new Set([...this.furnaces.values()].filter((f) => f.ownerKey === ownerKey).map((f) => f.id));
    return [...this.shards.values()].filter((s) => ownedIds.has(s.furnaceId));
  }

  async upsertShard(shard: FernaShardRecord): Promise<FernaShardRecord> {
    const now = new Date().toISOString();
    const record = { ...shard, createdAt: shard.createdAt || now, updatedAt: now };
    this.shards.set(record.id, record);
    return record;
  }

  async deleteShard(id: string): Promise<boolean> {
    return this.shards.delete(id);
  }
}

export class SupabaseFernaRepository implements FernaRepository {
  private url: string;
  private serviceKey: string;

  constructor(url: string, serviceKey: string, private readonly fetchImpl: typeof fetch = fetch) {
    this.url = url.replace(/\/+$/, '');
    this.serviceKey = serviceKey;
  }

  private async rest<T>(path: string, init: RequestInit = {}): Promise<T> {
    const res = await this.fetchImpl(`${this.url}/rest/v1/${path}`, {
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
      throw new FernaServiceError(`Supabase Ferna query failed (${res.status}): ${text.slice(0, 200)}`, 502, 'SUPABASE_ERROR');
    }
    if (res.status === 204) return [] as unknown as T;
    return (await res.json()) as T;
  }

  async listFurnaces(ownerKey: string): Promise<FernaFurnaceRecord[]> {
    const [furnaceRows, shardRows] = await Promise.all([
      this.rest<Record<string, any>[]>(
        `ferna_furnaces?owner_key=eq.${encodeURIComponent(ownerKey)}&order=updated_at.desc`
      ),
      this.rest<Record<string, any>[]>(`ferna_shards?order=created_at.asc`),
    ]);
    const shardsByFurnace = new Map<string, FernaShardRecord[]>();
    for (const row of shardRows) {
      const shard = mapShardRow(row);
      const list = shardsByFurnace.get(shard.furnaceId) || [];
      list.push(shard);
      shardsByFurnace.set(shard.furnaceId, list);
    }
    return furnaceRows.map((row) => {
      const base = mapFurnaceRow(row);
      const shards = shardsByFurnace.get(base.id) || [];
      return { ...base, shards, usage: calculateFurnaceUsage(shards) };
    });
  }

  async getFurnace(id: string): Promise<FernaFurnaceRecord | null> {
    const rows = await this.rest<Record<string, any>[]>(`ferna_furnaces?id=eq.${encodeURIComponent(id)}&limit=1`);
    if (!rows.length) return null;
    const shards = await this.listShardsForFurnace(id);
    return { ...mapFurnaceRow(rows[0]), shards, usage: calculateFurnaceUsage(shards) };
  }

  async upsertFurnace(furnace: Omit<FernaFurnaceRecord, 'shards' | 'usage'>) {
    const now = new Date().toISOString();
    const payload = {
      id: furnace.id,
      owner_key: furnace.ownerKey,
      slug: furnace.slug,
      name: furnace.name,
      description: furnace.description,
      stack_profile: furnace.stackProfile,
      language: furnace.language,
      framework: furnace.framework,
      attached_repo_url: furnace.attachedRepoUrl,
      attached_repo_branch: furnace.attachedRepoBranch || 'main',
      status: furnace.status,
      metadata: furnace.metadata || {},
      updated_at: now,
    };
    const rows = await this.rest<Record<string, any>[]>(`ferna_furnaces?on_conflict=id`, {
      method: 'POST',
      headers: { Prefer: 'resolution=merge-duplicates,return=representation' },
      body: JSON.stringify(payload),
    });
    return mapFurnaceRow(rows[0] || payload);
  }

  async deleteFurnace(id: string): Promise<boolean> {
    const rows = await this.rest<Record<string, any>[]>(`ferna_furnaces?id=eq.${encodeURIComponent(id)}`, {
      method: 'DELETE',
    });
    return rows.length > 0;
  }

  async listShardsForFurnace(furnaceId: string): Promise<FernaShardRecord[]> {
    const rows = await this.rest<Record<string, any>[]>(
      `ferna_shards?furnace_id=eq.${encodeURIComponent(furnaceId)}&order=created_at.asc`
    );
    return rows.map(mapShardRow);
  }

  async listAllShards(ownerKey: string): Promise<FernaShardRecord[]> {
    const furnaces = await this.listFurnaces(ownerKey);
    return furnaces.flatMap((f) => f.shards);
  }

  async upsertShard(shard: FernaShardRecord): Promise<FernaShardRecord> {
    const now = new Date().toISOString();
    const payload = {
      id: shard.id,
      furnace_id: shard.furnaceId,
      category: shard.category,
      provider: shard.provider,
      provider_account_id: shard.providerAccountId,
      remote_worker_id: shard.remoteWorkerId,
      label: shard.label,
      enabled: shard.enabled,
      quota_used: shard.quotaUsed,
      quota_total: shard.quotaTotal,
      quota_unit: shard.quotaUnit,
      health_status: shard.healthStatus,
      metadata: shard.metadata || {},
      updated_at: now,
    };
    const rows = await this.rest<Record<string, any>[]>(`ferna_shards?on_conflict=id`, {
      method: 'POST',
      headers: { Prefer: 'resolution=merge-duplicates,return=representation' },
      body: JSON.stringify(payload),
    });
    return mapShardRow(rows[0] || payload);
  }

  async deleteShard(id: string): Promise<boolean> {
    const rows = await this.rest<Record<string, any>[]>(`ferna_shards?id=eq.${encodeURIComponent(id)}`, {
      method: 'DELETE',
    });
    return rows.length > 0;
  }
}

export interface FernaServiceDeps {
  repo: FernaRepository;
  env?: Record<string, string | undefined>;
  listConsolidatedAccounts?: () => Promise<FernaAccountCandidate[]>;
}

export interface FernaActivityEntry {
  id: string;
  timestamp: string;
  source: 'furnace' | 'repo' | 'shard' | 'worker';
  level: 'info' | 'success' | 'warn' | 'error';
  action: string;
  message: string;
  details?: Record<string, unknown>;
}

export interface FernaActivityPayload {
  furnaceId: string;
  furnaceName: string;
  furnaceSlug: string;
  status: FernaFurnaceStatus;
  loadedRepo: {
    url: string | null;
    branch: string;
  };
  shardCount: number;
  events: FernaActivityEntry[];
  fetchedAt: string;
}

export interface FernaExecResult {
  ok: boolean;
  command: string;
  exitCode: number;
  output: string;
  dispatched?: boolean;
  jobId?: string | null;
  workerId?: string | null;
  latencyMs: number;
  executedAt: string;
  furnace: FernaFurnaceRecord;
}

const FERNA_ACTIVITY_LIMIT = 50;

const SKIPO_ALLOWED_SUBCOMMANDS = new Set([
  'inspect',
  'check',
  'diagnose',
  'plan',
  'verify',
  'test',
  'sync',
  'update',
  'repair',
  'clean',
  'auth',
  'workspacemenu',
  'add',
  'adopt',
  'create',
]);

const SHELL_UNSAFE_PATTERN = /[;&|`$<>\\\r\n]/;

function appendFernaActivity(
  metadata: Record<string, unknown> | undefined,
  entries: FernaActivityEntry[]
): Record<string, unknown> {
  const base = metadata && typeof metadata === 'object' ? { ...metadata } : {};
  const existing = Array.isArray(base.activityLog) ? (base.activityLog as FernaActivityEntry[]) : [];
  return {
    ...base,
    activityLog: [...existing, ...entries].slice(-FERNA_ACTIVITY_LIMIT),
  };
}

export class FernaService {
  private repo: FernaRepository;
  private env: Record<string, string | undefined>;
  private customAccountsLoader?: () => Promise<FernaAccountCandidate[]>;

  constructor(deps: FernaServiceDeps) {
    this.repo = deps.repo;
    this.env = deps.env || {};
    this.customAccountsLoader = deps.listConsolidatedAccounts;
  }

  async listConsolidatedAccounts(): Promise<FernaAccountCandidate[]> {
    if (this.customAccountsLoader) return this.customAccountsLoader();
    const results: FernaAccountCandidate[] = [];

    try {
      const vault = createVaultService(this.env);
      const vaultAccounts = await vault.listAccounts();
      for (const acc of vaultAccounts || []) {
        const provider = String((acc as any).provider || '').trim().toLowerCase();
        const specs = mapVaultProviderToFernaProviders(provider);
        for (const spec of specs) {
          results.push({
            id: `${(acc as any).id}:${spec.id}`,
            source: 'vault',
            vaultProvider: provider,
            fernaProvider: spec.id,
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
      // Vault unavailable in offline/test mode; continue cleanly.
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
          fernaProvider: 'atax_remote',
          providerLabel: 'ATAX Remote Worker',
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
    const [furnaces, accounts] = await Promise.all([
      this.repo.listFurnaces(ownerKey),
      this.listConsolidatedAccounts(),
    ]);
    const allShards = furnaces.flatMap((f) => f.shards);
    const aggregateUsage = calculateFurnaceUsage(allShards);
    return {
      element: 'ferna',
      unitName: 'Furnace',
      categories: FERNA_SHARD_CATEGORIES,
      stackProfiles: FERNA_STACK_PROFILES,
      providerCatalog: FERNA_PROVIDER_CATALOG,
      fmrlPolicy: FERNA_FMRL_POLICY,
      furnaces,
      accounts,
      summary: {
        furnaceCount: furnaces.length,
        ...aggregateUsage,
        availableAccountCount: accounts.length,
      },
      fetchedAt: new Date().toISOString(),
    };
  }

  async createFurnace(input: Record<string, any>, ownerKey = 'default'): Promise<FernaFurnaceRecord> {
    const check = validateFurnaceInput(input);
    if (!check.ok) throw new FernaServiceError(check.errors.join(' '), 400, 'INVALID_FURNACE');

    const profileId = String(input.stackProfile || input.stack_profile || 'custom').trim();
    const preset = FERNA_STACK_PROFILES.find((p) => p.id === profileId);
    const name = String(input.name).trim();
    const id = String(input.id || makeId('furnace'));
    const slug = normalizeFernaSlug(input.slug || name, id);

    const attachedRepoUrl = input.attachedRepoUrl ? String(input.attachedRepoUrl).trim() : null;
    const attachedRepoBranch = String(input.attachedRepoBranch || 'main').trim() || 'main';
    const now = new Date().toISOString();
    const initialEvents: FernaActivityEntry[] = [
      {
        id: makeId('fact'),
        timestamp: now,
        source: 'furnace',
        level: 'success',
        action: 'furnace.created',
        message: `Furnace "${name}" created (${profileId}).`,
      },
    ];
    if (attachedRepoUrl) {
      initialEvents.push({
        id: makeId('fact'),
        timestamp: now,
        source: 'repo',
        level: 'info',
        action: 'repo.loaded',
        message: `Loaded repository ${attachedRepoUrl} @ ${attachedRepoBranch}`,
        details: { url: attachedRepoUrl, branch: attachedRepoBranch },
      });
    }

    const saved = await this.repo.upsertFurnace({
      id,
      ownerKey,
      slug,
      name,
      description: String(input.description || '').trim(),
      stackProfile: profileId,
      language: String(input.language || preset?.language || '').trim(),
      framework: String(input.framework || preset?.framework || '').trim(),
      attachedRepoUrl,
      attachedRepoBranch,
      status: (String(input.status || 'ready').trim().toLowerCase()) as FernaFurnaceStatus,
      metadata: appendFernaActivity(
        (input.metadata && typeof input.metadata === 'object' ? input.metadata : {}) as Record<string, unknown>,
        initialEvents
      ),
    });

    return { ...saved, shards: [], usage: calculateFurnaceUsage([]) };
  }

  async updateFurnace(id: string, patch: Record<string, any>): Promise<FernaFurnaceRecord> {
    const existing = await this.repo.getFurnace(id);
    if (!existing) throw new FernaServiceError(`Furnace "${id}" not found.`, 404, 'FURNACE_NOT_FOUND');

    const nextName = patch.name !== undefined ? String(patch.name).trim() : existing.name;
    const nextStatus = patch.status !== undefined ? String(patch.status).trim().toLowerCase() : existing.status;
    const check = validateFurnaceInput({ name: nextName, status: nextStatus });
    if (!check.ok) throw new FernaServiceError(check.errors.join(' '), 400, 'INVALID_FURNACE');

    const nextRepoUrl =
      patch.attachedRepoUrl !== undefined
        ? (patch.attachedRepoUrl ? String(patch.attachedRepoUrl).trim() : null)
        : existing.attachedRepoUrl;
    const nextRepoBranch =
      patch.attachedRepoBranch !== undefined
        ? (String(patch.attachedRepoBranch || 'main').trim() || 'main')
        : existing.attachedRepoBranch;

    const now = new Date().toISOString();
    const newEvents: FernaActivityEntry[] = [];
    if (nextRepoUrl !== existing.attachedRepoUrl || nextRepoBranch !== existing.attachedRepoBranch) {
      newEvents.push({
        id: makeId('fact'),
        timestamp: now,
        source: 'repo',
        level: 'info',
        action: nextRepoUrl ? 'repo.checkout' : 'repo.detached',
        message: nextRepoUrl
          ? `Checked out repository ${nextRepoUrl} @ ${nextRepoBranch}`
          : 'Detached active repository from Furnace',
        details: { url: nextRepoUrl, branch: nextRepoBranch },
      });
    }
    if (nextStatus !== existing.status) {
      newEvents.push({
        id: makeId('fact'),
        timestamp: now,
        source: 'furnace',
        level: nextStatus === 'error' ? 'error' : 'info',
        action: 'furnace.status',
        message: `Furnace status changed: ${existing.status} -> ${nextStatus}`,
      });
    }

    const baseMeta = patch.metadata && typeof patch.metadata === 'object' ? patch.metadata : existing.metadata;
    const nextMeta = newEvents.length > 0 ? appendFernaActivity(baseMeta, newEvents) : baseMeta;

    const saved = await this.repo.upsertFurnace({
      id: existing.id,
      ownerKey: existing.ownerKey,
      slug: patch.slug !== undefined ? normalizeFernaSlug(patch.slug, existing.slug) : existing.slug,
      name: nextName,
      description: patch.description !== undefined ? String(patch.description).trim() : existing.description,
      stackProfile: patch.stackProfile !== undefined ? String(patch.stackProfile).trim() : existing.stackProfile,
      language: patch.language !== undefined ? String(patch.language).trim() : existing.language,
      framework: patch.framework !== undefined ? String(patch.framework).trim() : existing.framework,
      attachedRepoUrl: nextRepoUrl,
      attachedRepoBranch: nextRepoBranch,
      status: nextStatus as FernaFurnaceStatus,
      metadata: nextMeta,
      createdAt: existing.createdAt,
    });

    const shards = await this.repo.listShardsForFurnace(id);
    return { ...saved, shards, usage: calculateFurnaceUsage(shards) };
  }

  async deleteFurnace(id: string): Promise<{ deleted: boolean; id: string }> {
    const deleted = await this.repo.deleteFurnace(id);
    if (!deleted) throw new FernaServiceError(`Furnace "${id}" not found.`, 404, 'FURNACE_NOT_FOUND');
    return { deleted: true, id };
  }

  async addShard(furnaceId: string, input: Record<string, any>): Promise<FernaShardRecord> {
    const furnace = await this.repo.getFurnace(furnaceId);
    if (!furnace) throw new FernaServiceError(`Furnace "${furnaceId}" not found.`, 404, 'FURNACE_NOT_FOUND');

    const check = validateFernaShardInput(input);
    if (!check.ok || !check.normalizedProvider) {
      throw new FernaServiceError(check.errors.join(' '), 400, 'INVALID_FERNA_SHARD');
    }

    const spec = FERNA_PROVIDER_CATALOG[check.normalizedProvider];
    const shard: FernaShardRecord = {
      id: String(input.id || makeId('fshard')),
      furnaceId,
      category: String(input.category).trim().toLowerCase() as FernaShardCategory,
      provider: check.normalizedProvider,
      providerAccountId: input.providerAccountId ? String(input.providerAccountId).trim() : null,
      remoteWorkerId: input.remoteWorkerId ? String(input.remoteWorkerId).trim() : null,
      label: String(input.label || spec.label).trim(),
      enabled: input.enabled !== false,
      quotaUsed: input.quotaUsed == null ? null : Number(input.quotaUsed),
      quotaTotal: input.quotaTotal == null ? null : Number(input.quotaTotal),
      quotaUnit: input.quotaUnit ? String(input.quotaUnit) : spec.defaultUnit,
      healthStatus: (input.healthStatus || 'healthy') as FernaShardRecord['healthStatus'],
      metadata: (input.metadata && typeof input.metadata === 'object' ? input.metadata : {}) as Record<string, unknown>,
    };

    const savedShard = await this.repo.upsertShard(shard);
    const now = new Date().toISOString();
    await this.repo.upsertFurnace({
      id: furnace.id,
      ownerKey: furnace.ownerKey,
      slug: furnace.slug,
      name: furnace.name,
      description: furnace.description,
      stackProfile: furnace.stackProfile,
      language: furnace.language,
      framework: furnace.framework,
      attachedRepoUrl: furnace.attachedRepoUrl,
      attachedRepoBranch: furnace.attachedRepoBranch,
      status: furnace.status,
      metadata: appendFernaActivity(furnace.metadata, [
        {
          id: makeId('fact'),
          timestamp: now,
          source: 'shard',
          level: 'success',
          action: 'shard.attached',
          message: `Attached ${savedShard.category} shard "${savedShard.label}" (${savedShard.provider}${savedShard.remoteWorkerId ? ` · ${savedShard.remoteWorkerId}` : ''})`,
          details: { shardId: savedShard.id, category: savedShard.category, provider: savedShard.provider },
        },
      ]),
      createdAt: furnace.createdAt,
    });
    return savedShard;
  }

  async deleteShard(shardId: string): Promise<{ deleted: boolean; id: string }> {
    const deleted = await this.repo.deleteShard(shardId);
    if (!deleted) throw new FernaServiceError(`Ferna shard "${shardId}" not found.`, 404, 'SHARD_NOT_FOUND');
    return { deleted: true, id: shardId };
  }

  async getFurnaceActivity(furnaceId: string): Promise<FernaActivityPayload> {
    const furnace = await this.repo.getFurnace(furnaceId);
    if (!furnace) throw new FernaServiceError(`Furnace "${furnaceId}" not found.`, 404, 'FURNACE_NOT_FOUND');

    const shards = await this.repo.listShardsForFurnace(furnaceId);
    const persisted = Array.isArray(furnace.metadata?.activityLog)
      ? (furnace.metadata.activityLog as FernaActivityEntry[])
      : [];

    const events: FernaActivityEntry[] = [...persisted];

    // If any attached shards reference ATAX Remote workers, merge recent remote worker jobs when Supabase is configured.
    const workerIds = shards
      .map((s) => s.remoteWorkerId)
      .filter((id): id is string => Boolean(id && id.trim()));

    const supabaseUrl = String(
      this.env.ATAX_SUPABASE_URL || this.env.SUPABASE_URL || this.env.VITE_SUPABASE_URL || ''
    ).trim().replace(/\/+$/, '');
    const serviceKey = String(
      this.env.ATAX_SUPABASE_SECRET_KEY ||
        this.env.SUPABASE_SERVICE_ROLE_KEY ||
        this.env.SUPABASE_SECRET_KEY ||
        this.env.SUPABASE_KEY ||
        ''
    ).trim();

    if (workerIds.length > 0 && supabaseUrl && serviceKey) {
      try {
        const filter = workerIds.map((w) => encodeURIComponent(w)).join(',');
        const res = await fetch(
          `${supabaseUrl}/rest/v1/atax_local_worker_jobs?worker_id=in.(${filter})&order=created_at.desc&limit=15`,
          {
            headers: {
              apikey: serviceKey,
              Authorization: `Bearer ${serviceKey}`,
            },
          }
        );
        if (res.ok) {
          const jobs = (await res.json()) as Record<string, any>[];
          for (const job of jobs || []) {
            const jobStatus = String(job.status || 'unknown').toLowerCase();
            const level: FernaActivityEntry['level'] =
              jobStatus === 'failed' || jobStatus === 'error'
                ? 'error'
                : jobStatus === 'completed' || jobStatus === 'succeeded'
                  ? 'success'
                  : jobStatus === 'cancelled'
                    ? 'warn'
                    : 'info';
            const cmd = String(job.command || job.job_type || 'remote job').slice(0, 140);
            events.push({
              id: `wjob:${String(job.id || makeId('wjob'))}`,
              timestamp: String(job.completed_at || job.started_at || job.created_at || new Date().toISOString()),
              source: 'worker',
              level,
              action: `worker.${jobStatus}`,
              message: `[${String(job.worker_id || 'worker')}] ${cmd} (${jobStatus}${job.exit_code != null ? `, exit ${job.exit_code}` : ''})`,
              details: {
                workerId: job.worker_id,
                jobId: job.id,
                status: job.status,
                exitCode: job.exit_code ?? null,
              },
            });
          }
        }
      } catch {
        // Remote worker job history unavailable in offline/test mode.
      }
    }

    events.sort((a, b) => String(a.timestamp || '').localeCompare(String(b.timestamp || '')));

    return {
      furnaceId: furnace.id,
      furnaceName: furnace.name,
      furnaceSlug: furnace.slug,
      status: furnace.status,
      loadedRepo: {
        url: furnace.attachedRepoUrl,
        branch: furnace.attachedRepoBranch || 'main',
      },
      shardCount: shards.length,
      events: events.slice(-FERNA_ACTIVITY_LIMIT),
      fetchedAt: new Date().toISOString(),
    };
  }

  async execCommand(furnaceId: string, commandRaw: string): Promise<FernaExecResult> {
    const command = String(commandRaw || '').trim();
    if (!command) {
      throw new FernaServiceError('Command is required.', 400, 'EMPTY_COMMAND');
    }
    const existing = await this.repo.getFurnace(furnaceId);
    if (!existing) throw new FernaServiceError(`Furnace "${furnaceId}" not found.`, 404, 'FURNACE_NOT_FOUND');

    const start = Date.now();
    const executedAt = new Date().toISOString();
    const lower = command.toLowerCase();

    let ok = true;
    let exitCode = 0;
    let output = '';
    let dispatched = false;
    let jobId: string | null = null;
    let workerId: string | null = null;
    let latestFurnace: FernaFurnaceRecord | null = null;

    if (lower === 'help' || lower === '?') {
      output = [
        `Furnace CLI — ${existing.name} (${existing.slug})`,
        'Built-in Furnace commands:',
        '  status | info                         Show Furnace stack, loaded repo & shards',
        '  repo                                  Show currently loaded repository and branch',
        '  repo checkout <url> [branch]          Load/swap the active repository on this Furnace',
        '  repo detach                           Detach the currently loaded repository',
        '  shards                                List attached CI, container, and worker shards',
        '  activity | logs                       Print recent Furnace activity events',
        'Skipo maintenance CLI (dispatched to attached ATAX Remote worker when available):',
        '  skipo inspect .                       Inspect Skipo planes, capabilities & wiring',
        '  skipo check . [--json|--human]        Read-only policy, semantic, lint & typecheck report',
        '  skipo diagnose .                      Diagnose architectural drift',
        '  skipo plan .                          Compute upgrade/reconciliation plan',
        '  skipo verify .                        Verify canonical Skipo compliance',
        '  skipo test .                          Run Skipo test suite',
        '  skipo sync . | skipo update .         Sync dependencies or update canonical shell',
        '  skipo repair [shell|auth|workspace|main] . [--plan]',
        '  skipo clean . --plan                  Preview cleanup plan without editing files',
      ].join('\n');
    } else if (lower === 'status' || lower === 'info') {
      const shards = await this.repo.listShardsForFurnace(furnaceId);
      output = [
        `Furnace:      ${existing.name} (${existing.slug})`,
        `Status:       ${existing.status}`,
        `Stack:        ${existing.stackProfile}${existing.language ? ` · ${existing.language}` : ''}${existing.framework ? ` · ${existing.framework}` : ''}`,
        `Loaded Repo:  ${existing.attachedRepoUrl ? `${existing.attachedRepoUrl} @ ${existing.attachedRepoBranch || 'main'}` : '(none loaded)'}`,
        `Shards:       ${shards.length} (${shards.map((s) => `${s.category}:${s.provider}${s.remoteWorkerId ? `[${s.remoteWorkerId}]` : ''}`).join(', ') || 'none'})`,
      ].join('\n');
    } else if (lower === 'repo') {
      output = existing.attachedRepoUrl
        ? `Loaded Repository: ${existing.attachedRepoUrl}\nBranch:            ${existing.attachedRepoBranch || 'main'}`
        : 'No repository currently loaded. Use `repo checkout <url> [branch]` to load one.';
    } else if (/^repo\s+(?:checkout|swap)\s+/i.test(command)) {
      const parts = command.split(/\s+/);
      const repoUrl = parts[2] || '';
      const repoBranch = parts[3] || 'main';
      if (!repoUrl) {
        ok = false;
        exitCode = 1;
        output = 'Usage: repo checkout <url> [branch]';
      } else {
        latestFurnace = await this.updateFurnace(furnaceId, {
          attachedRepoUrl: repoUrl,
          attachedRepoBranch: repoBranch,
        });
        output = `Checked out ${repoUrl} @ ${repoBranch} on Furnace "${existing.name}".`;
      }
    } else if (lower === 'repo detach') {
      latestFurnace = await this.updateFurnace(furnaceId, {
        attachedRepoUrl: null,
        attachedRepoBranch: 'main',
      });
      output = `Detached active repository from Furnace "${existing.name}".`;
    } else if (lower === 'shards') {
      const shards = await this.repo.listShardsForFurnace(furnaceId);
      if (shards.length === 0) {
        output = 'No shards attached to this Furnace yet.';
      } else {
        output = shards
          .map(
            (s) =>
              `- [${s.category}] ${s.label || s.provider} (${s.provider}${s.remoteWorkerId ? ` · worker:${s.remoteWorkerId}` : ''}) · ${s.healthStatus}`
          )
          .join('\n');
      }
    } else if (lower === 'activity' || lower === 'logs') {
      const act = await this.getFurnaceActivity(furnaceId);
      output =
        act.events.length === 0
          ? 'No activity recorded yet.'
          : act.events
              .slice(-15)
              .map((ev) => `${ev.timestamp} [${ev.source}] ${ev.message}`)
              .join('\n');
    } else if (/^skipo(\s+|$)/i.test(command)) {
      if (SHELL_UNSAFE_PATTERN.test(command)) {
        ok = false;
        exitCode = 1;
        output = 'Blocked: shell control operators (;, &&, ||, |, `, $, <, >) are not permitted in Furnace CLI.';
      } else {
        const tokens = command.split(/\s+/);
        const sub = (tokens[1] || '').toLowerCase();
        if (!sub || !SKIPO_ALLOWED_SUBCOMMANDS.has(sub)) {
          ok = false;
          exitCode = 1;
          output = `Unsupported Skipo subcommand "${tokens[1] || ''}". Allowed: ${Array.from(SKIPO_ALLOWED_SUBCOMMANDS).join(', ')}.`;
        } else {
          const shards = await this.repo.listShardsForFurnace(furnaceId);
          const workerShard = shards.find((s) => s.enabled && s.remoteWorkerId);
          const supabaseUrl = String(
            this.env.ATAX_SUPABASE_URL || this.env.SUPABASE_URL || this.env.VITE_SUPABASE_URL || ''
          )
            .trim()
            .replace(/\/+$/, '');
          const serviceKey = String(
            this.env.ATAX_SUPABASE_SECRET_KEY ||
              this.env.SUPABASE_SERVICE_ROLE_KEY ||
              this.env.SUPABASE_SECRET_KEY ||
              this.env.SUPABASE_KEY ||
              ''
          ).trim();

          if (workerShard?.remoteWorkerId && supabaseUrl && serviceKey) {
            workerId = workerShard.remoteWorkerId;
            const newJobId = makeId('fjob');
            try {
              const res = await fetch(`${supabaseUrl}/rest/v1/atax_local_worker_jobs`, {
                method: 'POST',
                headers: {
                  apikey: serviceKey,
                  Authorization: `Bearer ${serviceKey}`,
                  'Content-Type': 'application/json',
                  Prefer: 'return=representation',
                },
                body: JSON.stringify({
                  id: newJobId,
                  worker_id: workerId,
                  job_type: 'shell',
                  command,
                  status: 'queued',
                  metadata: {
                    source: 'ferna_cli',
                    furnaceId: existing.id,
                    furnaceSlug: existing.slug,
                    repoUrl: existing.attachedRepoUrl,
                    repoBranch: existing.attachedRepoBranch || 'main',
                  },
                }),
              });
              if (res.ok) {
                dispatched = true;
                jobId = newJobId;
                output = [
                  `Queued Skipo CLI command on ATAX Remote worker "${workerId}"`,
                  `Job ID:  ${jobId}`,
                  `Repo:    ${existing.attachedRepoUrl ? `${existing.attachedRepoUrl} @ ${existing.attachedRepoBranch || 'main'}` : '(worker default workspace)'}`,
                  `Command: ${command}`,
                  'Refresh the Activity Console to track worker execution progress.',
                ].join('\n');
              } else {
                const errText = await res.text().catch(() => '');
                ok = false;
                exitCode = 1;
                output = `Failed to queue Skipo command on worker "${workerId}" (HTTP ${res.status}): ${errText.slice(0, 200)}`;
              }
            } catch (err) {
              ok = false;
              exitCode = 1;
              output = `Failed to dispatch Skipo command to worker "${workerId}": ${err instanceof Error ? err.message : String(err)}`;
            }
          } else {
            output = [
              `Validated Skipo CLI command: ${command}`,
              `Target Repo: ${existing.attachedRepoUrl ? `${existing.attachedRepoUrl} @ ${existing.attachedRepoBranch || 'main'}` : '(none loaded — run `repo checkout <url> [branch]`)'}`,
              workerShard?.remoteWorkerId
                ? `Attached Worker: ${workerShard.remoteWorkerId} (Supabase worker queue not configured in this environment)`
                : 'Execution Note: Attach an online ATAX Remote worker shard to execute Skipo commands live on a worker host, or dispatch via CI.',
            ].join('\n');
          }
        }
      }
    } else {
      ok = false;
      exitCode = 127;
      output = `Unknown Furnace command "${command.split(/\s+/)[0]}". Type "help" for available Furnace and Skipo CLI commands.`;
    }

    const latencyMs = Date.now() - start;
    const baseRecord = latestFurnace || existing;
    const updated = await this.updateFurnace(furnaceId, {
      metadata: appendFernaActivity(baseRecord.metadata, [
        {
          id: makeId('fact'),
          timestamp: executedAt,
          source: dispatched ? 'worker' : 'furnace',
          level: ok ? 'info' : 'error',
          action: dispatched ? 'cli.dispatched' : 'cli.exec',
          message: `$ ${command.slice(0, 160)}${dispatched && workerId ? ` -> queued on ${workerId}` : ok ? '' : ` (exit ${exitCode})`}`,
          details: { exitCode, latencyMs, dispatched, jobId, workerId },
        },
      ]),
    });

    return {
      ok,
      command,
      exitCode,
      output,
      ...(dispatched ? { dispatched: true, jobId, workerId } : {}),
      latencyMs,
      executedAt,
      furnace: updated,
    };
  }
}

export function createFernaServiceFromEnv(env: Record<string, string | undefined>): FernaService {
  const supabaseUrl = String(
    env.ATAX_SUPABASE_URL || env.SUPABASE_URL || env.VITE_SUPABASE_URL || ''
  ).trim();
  const serviceKey = String(
    env.ATAX_SUPABASE_SECRET_KEY || env.SUPABASE_SERVICE_ROLE_KEY || env.SUPABASE_SECRET_KEY || env.SUPABASE_KEY || ''
  ).trim();
  const repo: FernaRepository =
    env.ATAX_DB && typeof (env.ATAX_DB as any).prepare === 'function'
      ? new SupabaseFernaRepository('https://d1.internal', 'd1-internal', createD1Fetch(env.ATAX_DB as any, env as Record<string, any>))
      : supabaseUrl && serviceKey
        ? new SupabaseFernaRepository(supabaseUrl, serviceKey)
        : new InMemoryFernaRepository();
  return new FernaService({ repo, env });
}
