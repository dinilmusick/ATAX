import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Clock,
  Database,
  ExternalLink,
  Eye,
  FileText,
  GitBranch,
  Search,
  HardDrive,
  Plus,
  RefreshCw,
  RotateCcw,
  Server,
  ShieldAlert,
  ShieldCheck,
  Trash2,
  X,
} from 'lucide-react';
import {
  searchHydraAssets,
  type HydraAssetSearchHit,
  type HydraCategory,
  HydraLayoutRole,
  HydraShardRecord,
  HydraSyncScheduleMode,
} from '../../../../shared/elements/hydra/contract.mjs';
import {
  HydraMultiLanePanel,
  type HydraLaneTileData,
  type HydraMultiLaneDiversityData,
  type HydraUnusableAccountItem,
  type HydraInventorySummaryData,
  type HydraIntraDriveSummaryData,
  type HydraSchedulerStateData,
  type HydraTwoPlaneHealthData,
} from './HydraMultiLanePanel';

interface HydraOverviewPayload {
  drive: {
    driveId: string;
    name: string;
    isPrimary?: boolean;
    isMandatory?: boolean;
    mirrorRequired?: boolean;
    status: 'healthy' | 'degraded' | 'unconfigured' | 'blocked' | 'syncing';
    syncScheduleMode: HydraSyncScheduleMode;
    syncIntervalMinutes: number;
    tombstoneRetentionDays: number;
    lastSyncAt: string | null;
    lastVerifiedAt: string | null;
    nextSyncAt: string | null;
  };
  layouts: {
    primary: { layoutId: string; role: 'primary'; label: string };
    mirror: { layoutId: string; role: 'mirror'; label: string };
    physicalMirror?: { layoutId: string; role: 'physical_mirror'; label: string };
  };
  shards: {
    primary: HydraShardRecord[];
    mirror: HydraShardRecord[];
    physicalMirror?: HydraShardRecord[];
    physical_mirror?: HydraShardRecord[];
  };
  capacityParity?: {
    parityMet: boolean;
    totalPrimaryGb: number;
    totalMirrorGb: number;
    totalDeficitGb: number;
    thirdMirror: {
      role: 'physical_mirror';
      configured: boolean;
      shardCount: number;
      workerIds: string[];
      capacityGb: number | null;
    };
    alerts: Array<{
      code: string;
      severity: 'warning' | 'error';
      category?: HydraCategory;
      deficitGb?: number;
      message: string;
      recommendedAccountAdditions?: Array<{
        provider: string;
        label: string;
        freeTierGb: number;
        accountsNeeded: number;
      }>;
    }>;
  };
  mandatoryPolicy?: {
    primaryDriveRequired: boolean;
    primaryDriveDeletable: boolean;
    mirrorRequired: boolean;
    hasPrimaryShards: boolean;
    hasMirrorShards: boolean;
    providerIndependent: boolean;
    primaryCategories: HydraCategory[];
    coveredMirrorCategories: HydraCategory[];
    missingMirrorCategories: HydraCategory[];
    compliant: boolean;
  };
  autoBackup?: {
    enabled: boolean;
    mandatory: boolean;
    deterministic: boolean;
    mode: string;
  };
  shardLinks?: Array<{
    linkId: string;
    category: HydraCategory;
    primaryShardId: string;
    mirrorShardId: string;
    autoReplicate: boolean;
    status: string;
  }>;
  independence: {
    independent: boolean;
    primaryProviderFamilies: string[];
    mirrorProviderFamilies: string[];
    primaryWorkerIds: string[];
    mirrorWorkerIds: string[];
    overlappingProviders: string[];
    overlappingWorkers: string[];
    violations: Array<{ code: string; message: string }>;
  };
  capacity: {
    parityStatus: 'verified' | 'mismatch' | 'unknown' | 'unconfigured';
    aggregateVerified: boolean;
    usableTotalBytes: number | null;
    usableAvailableBytes: number | null;
    imbalanceRatio: number | null;
    primary: {
      totalShards: number;
      enabledShards: number;
      healthyWritableShards: number;
      connectedAccountCount: number;
      unknownCapacityShards: number;
      capacityVerified: boolean;
      verifiedTotalBytes: number | null;
      verifiedAvailableBytes: number | null;
    };
    mirror: {
      totalShards: number;
      enabledShards: number;
      healthyWritableShards: number;
      connectedAccountCount: number;
      unknownCapacityShards: number;
      capacityVerified: boolean;
      verifiedTotalBytes: number | null;
      verifiedAvailableBytes: number | null;
    };
    categoryParity: Record<
      HydraCategory,
      {
        category: HydraCategory;
        status: string;
        primaryAvailableBytes: number | null;
        mirrorAvailableBytes: number | null;
        usableAvailableBytes: number | null;
        primaryShards: number;
        mirrorShards: number;
        primaryHealthyShards: number;
        mirrorHealthyShards: number;
        capacityVerified: boolean;
      }
    >;
    missingCategories: Array<{ category: HydraCategory; missingOn: HydraLayoutRole }>;
  };
  assets: Array<{
    assetId: string;
    logicalPath: string;
    classificationCategory: HydraCategory;
    protectionStatus: string;
    sizeBytes: number;
    sensitivity: string;
    updatedAt: string;
  }>;
  tombstones: Array<{
    tombstoneId: string;
    assetId: string;
    logicalPath: string;
    mirrorDeleteStatus: string;
    retainUntil: string;
    deletedAt: string;
  }>;
  recentSyncRuns: Array<{
    runId: string;
    triggerType: string;
    status: string;
    assetsScanned: number;
    assetsSynced: number;
    assetsVerified: number;
    assetsFailed: number;
    startedAt: string;
    completedAt: string | null;
    errorMessage: string | null;
  }>;
  warnings: Array<{
    code: string;
    severity: 'warning' | 'error';
    message: string;
    category?: HydraCategory;
  }>;
  availableProviders: Record<
    string,
    {
      provider: string;
      family: string;
      category: HydraCategory;
      label: string;
      requiresAccountAlias: boolean;
      requiresWorkerId: boolean;
    }
  >;
  connectedAccounts: Array<{
    provider: string;
    providerFamily: string;
    category: HydraCategory;
    accountAlias: string;
    label: string;
    healthy: boolean;
  }>;
  remoteWorkers: Array<{
    workerId: string;
    displayName: string;
    platform: string;
    online: boolean;
    lastHeartbeatAt: string | null;
  }>;
  laneTiles?: HydraLaneTileData[];
  multiLaneDiversity?: HydraMultiLaneDiversityData;
  unusableAccounts?: HydraUnusableAccountItem[];
  inventorySummary?: HydraInventorySummaryData;
  intraDriveSummary?: HydraIntraDriveSummaryData;
  schedulerState?: HydraSchedulerStateData | null;
  twoPlaneHealth?: HydraTwoPlaneHealthData;
}

interface HydraViewProps {
  refreshTick?: number;
  onLoadingChange?: (loading: boolean) => void;
}

function formatBytes(bytes: number | null | undefined): string {
  if (bytes === null || bytes === undefined || !Number.isFinite(bytes)) return 'Unverified';
  if (bytes === 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let idx = 0;
  let val = bytes;
  while (val >= 1024 && idx < units.length - 1) {
    val /= 1024;
    idx += 1;
  }
  return `${val >= 100 ? val.toFixed(0) : val >= 10 ? val.toFixed(1) : val.toFixed(2)} ${units[idx]}`;
}

function formatTimestamp(iso: string | null | undefined): string {
  if (!iso) return 'Never';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return 'Never';
  return d.toLocaleString();
}

const CATEGORY_META: Record<HydraCategory, { label: string; icon: React.ComponentType<{ className?: string }>; hint: string }> = {
  git: { label: 'Git', icon: GitBranch, hint: 'Repositories, code, docs & small files' },
  bucket: { label: 'Bucket', icon: HardDrive, hint: 'Large media, archives & binary assets' },
  database: { label: 'Database', icon: Database, hint: 'Managed Supabase, Neon, Turso & SQL/NoSQL shards' },
  physical: { label: 'Physical', icon: Server, hint: 'Private, offline & local-only ATAX Remote workers' },
};

export function HydraView({ refreshTick = 0, onLoadingChange }: HydraViewProps) {
  const [overview, setOverview] = useState<HydraOverviewPayload | null>(null);
  const [vaultAccounts, setVaultAccounts] = useState<Array<{
    accountId: string;
    vaultProvider: string;
    accountAlias: string;
    label: string;
    status: string;
    categories: HydraCategory[];
    hydraProviders: Array<{ provider: string; family: string; category: HydraCategory; label: string }>;
  }>>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [actionBusy, setActionBusy] = useState(false);
  const [assetSearchQuery, setAssetSearchQuery] = useState('');
  const [assetTagFilter, setAssetTagFilter] = useState<string>('all');
  const [viewerLoading, setViewerLoading] = useState(false);
  const [viewerAsset, setViewerAsset] = useState<{
    asset: { assetId: string; logicalPath: string; mimeType?: string; sizeBytes?: number; sha256Checksum?: string };
    contentText: string | null;
    contentBase64: string;
    servedFromRole?: string;
    provider?: string;
    healedShards?: string[];
    primaryUrl?: string | null;
    mirrorUrl?: string | null;
    links?: {
      primary: { label: string; provider: string | null; url: string | null } | null;
      mirror: { label: string; provider: string | null; url: string | null } | null;
      physicalMirrors: Array<{ label: string; workerId?: string | null; url: string | null }>;
    };
    tags?: string[];
  } | null>(null);
  const [viewerError, setViewerError] = useState<string | null>(null);
  const [actionMessage, setActionMessage] = useState<string | null>(null);
  const [editingRole, setEditingRole] = useState<HydraLayoutRole | null>(null);

  const [formCategory, setFormCategory] = useState<HydraCategory>('git');
  const [formProvider, setFormProvider] = useState<string>('github');
  const [formAccountAlias, setFormAccountAlias] = useState<string>('');
  const [formWorkerId, setFormWorkerId] = useState<string>('');
  const [formTargetNamespace, setFormTargetNamespace] = useState<string>('');
  const [formBasePath, setFormBasePath] = useState<string>('');
  const [formQuotaGb, setFormQuotaGb] = useState<string>('');

  const fetchOverview = useCallback(async () => {
    setLoading(true);
    onLoadingChange?.(true);
    setError(null);
    try {
      const [resp, acctResp] = await Promise.all([
        fetch('/api/hydra/overview', { credentials: 'include', cache: 'no-store' }),
        fetch('/api/hydra/accounts', { credentials: 'include', cache: 'no-store' }).catch(() => null),
      ]);
      const data = await resp.json();
      if (!resp.ok || !data.ok) {
        throw new Error(data.error || `Failed to load Hydra overview (HTTP ${resp.status}).`);
      }
      setOverview(data.overview ?? data);
      if (acctResp && acctResp.ok) {
        const acctData = await acctResp.json().catch(() => null);
        if (acctData && Array.isArray(acctData.accounts)) {
          setVaultAccounts(acctData.accounts);
        }
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load Hydra overview.');
    } finally {
      setLoading(false);
      onLoadingChange?.(false);
    }
  }, [onLoadingChange]);

  useEffect(() => {
    void fetchOverview();
  }, [fetchOverview, refreshTick]);

  const providersForCategory = useMemo(() => {
    if (!overview) return [];
    return Object.values(overview.availableProviders).filter((p) => p.category === formCategory);
  }, [overview, formCategory]);

  useEffect(() => {
    if (providersForCategory.length > 0 && !providersForCategory.some((p) => p.provider === formProvider)) {
      setFormProvider(providersForCategory[0].provider);
    }
  }, [providersForCategory, formProvider]);

  const oppositeFamilies = useMemo(() => {
    if (!overview || !editingRole) return new Set<string>();
    return new Set(
      editingRole === 'mirror'
        ? overview.independence.primaryProviderFamilies
        : overview.independence.mirrorProviderFamilies
    );
  }, [overview, editingRole]);

  const oppositeWorkers = useMemo(() => {
    if (!overview || !editingRole) return new Set<string>();
    return new Set(
      editingRole === 'mirror'
        ? overview.independence.primaryWorkerIds
        : overview.independence.mirrorWorkerIds
    );
  }, [overview, editingRole]);

  const handleSyncNow = async () => {
    setActionBusy(true);
    setActionMessage(null);
    setError(null);
    try {
      const resp = await fetch('/api/hydra/sync', {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ triggerType: 'manual' }),
      });
      const data = await resp.json();
      if (!resp.ok || !data.ok) {
        throw new Error(data.error || `Sync failed (HTTP ${resp.status}).`);
      }
      setActionMessage(`Sync run ${data.run.status}: ${data.run.assetsVerified} verified, ${data.run.assetsSynced} synced.`);
      await fetchOverview();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Manual sync failed.');
    } finally {
      setActionBusy(false);
    }
  };

  const handleScheduleChange = async (syncScheduleMode: HydraSyncScheduleMode) => {
    setActionBusy(true);
    setError(null);
    try {
      const resp = await fetch('/api/hydra/config', {
        method: 'PUT',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ syncScheduleMode }),
      });
      const data = await resp.json();
      if (!resp.ok || !data.ok) {
        throw new Error(data.error || 'Failed to update schedule.');
      }
      setActionMessage(`Sync schedule updated to ${syncScheduleMode.replace(/_/g, ' ')}.`);
      await fetchOverview();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Schedule update failed.');
    } finally {
      setActionBusy(false);
    }
  };

  const handleAddShard = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingRole) return;
    setActionBusy(true);
    setError(null);
    setActionMessage(null);
    try {
      const quotaNum = formQuotaGb.trim() ? Math.round(Number(formQuotaGb) * 1024 * 1024 * 1024) : null;
      const resp = await fetch('/api/hydra/shards', {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          role: editingRole,
          category: formCategory,
          provider: formProvider,
          accountAlias: formCategory === 'physical' ? null : formAccountAlias.trim() || null,
          workerId: formCategory === 'physical' ? formWorkerId.trim() || null : null,
          targetNamespace: formTargetNamespace.trim(),
          basePath: formBasePath.trim(),
          enabled: true,
          writable: true,
          healthStatus: 'healthy',
          quotaTotalBytes: quotaNum,
          quotaAvailableBytes: quotaNum,
          capacityStatus: quotaNum !== null ? 'verified' : 'unknown',
        }),
      });
      const data = await resp.json();
      if (!resp.ok || !data.ok) {
        throw new Error(data.error || `Failed to save shard (HTTP ${resp.status}).`);
      }
      setFormAccountAlias('');
      setFormWorkerId('');
      setFormTargetNamespace('');
      setFormBasePath('');
      setFormQuotaGb('');
      setActionMessage(`Added ${formProvider} shard to ${editingRole} layout.`);
      await fetchOverview();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to add shard.');
    } finally {
      setActionBusy(false);
    }
  };

  const handleDeleteShard = async (shardId: string) => {
    setActionBusy(true);
    setError(null);
    try {
      const resp = await fetch(`/api/hydra/shards/${encodeURIComponent(shardId)}`, {
        method: 'DELETE',
        credentials: 'include',
      });
      const data = await resp.json();
      if (!resp.ok || !data.ok) {
        throw new Error(data.error || 'Failed to delete shard.');
      }
      setActionMessage('Removed shard from layout.');
      await fetchOverview();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to remove shard.');
    } finally {
      setActionBusy(false);
    }
  };

  const handleRestoreAsset = async (assetId: string) => {
    setActionBusy(true);
    setError(null);
    try {
      const resp = await fetch(`/api/hydra/assets/${encodeURIComponent(assetId)}/restore`, {
        method: 'POST',
        credentials: 'include',
      });
      const data = await resp.json();
      if (!resp.ok || !data.ok) {
        throw new Error(data.error || 'Restore failed.');
      }
      setActionMessage(`Restored ${data.asset.logicalPath} with verified checksum.`);
      await fetchOverview();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Restore failed.');
    } finally {
      setActionBusy(false);
    }
  };

  const allShardsFlat = useMemo(() => {
    if (!overview) return [];
    return [
      ...(overview.shards.primary || []),
      ...(overview.shards.mirror || []),
      ...(overview.shards.physicalMirror || overview.shards.physical_mirror || []),
    ];
  }, [overview]);

  const assetSearchHits = useMemo<HydraAssetSearchHit[]>(() => {
    if (!overview) return [];
    return searchHydraAssets(overview.assets as any, allShardsFlat as any, {
      query: assetSearchQuery,
      tags: assetTagFilter === 'all' ? [] : [assetTagFilter],
      limit: 50,
    });
  }, [overview, allShardsFlat, assetSearchQuery, assetTagFilter]);

  const handleOpenAssetViewer = useCallback(async (assetId: string) => {
    setViewerLoading(true);
    setViewerError(null);
    try {
      const resp = await fetch(`/api/hydra/assets/read?assetId=${encodeURIComponent(assetId)}`, {
        credentials: 'include',
      });
      const data = await resp.json().catch(() => ({}));
      if (!resp.ok) {
        throw new Error(data.error || `Failed to load asset (${resp.status})`);
      }
      setViewerAsset(data);
    } catch (err) {
      setViewerError(err instanceof Error ? err.message : 'Unable to load asset preview.');
    } finally {
      setViewerLoading(false);
    }
  }, []);

  if (loading && !overview) {
    return (
      <div data-testid="hydra-view-loading" className="p-6 border border-[var(--atax-theme-node-border)] bg-[var(--atax-theme-canvas-panel)] rounded-sm">
        <p className="text-xs font-mono text-[var(--atax-theme-text-muted)]">Loading Hydra / Hydrive telemetry...</p>
      </div>
    );
  }

  return (
    <div data-testid="hydra-view" className="flex flex-col gap-5">
      <section className="border border-[var(--atax-theme-node-border)] bg-[var(--atax-theme-canvas-panel)] rounded-sm p-4 flex flex-wrap items-center justify-between gap-4">
        <div className="flex items-center gap-3">
          <HardDrive className="w-5 h-5 text-[var(--atax-theme-accent)]" />
          <div>
            <div className="flex items-center gap-2">
              <h1 className="font-display text-base font-bold uppercase tracking-wider text-[var(--atax-theme-node-text)]">
                Hydra · {overview?.drive.name || 'Hydrive'}
              </h1>
              {overview && (
                <>
                <span
                  data-testid="hydra-status-badge"
                  className={`px-2 py-0.5 text-[10px] font-mono uppercase rounded-xs border ${
                    overview.drive.status === 'healthy'
                      ? 'border-emerald-500/40 text-emerald-300 bg-emerald-500/10'
                      : overview.drive.status === 'blocked'
                        ? 'border-rose-500/50 text-rose-300 bg-rose-500/10'
                        : 'border-amber-500/40 text-amber-300 bg-amber-500/10'
                  }`}
                >
                  {overview.drive.status}
                </span>
                <span
                  data-testid="hydra-mandatory-primary-badge"
                  className="px-2 py-0.5 text-[10px] font-mono uppercase rounded-xs border border-sky-500/40 text-sky-300 bg-sky-500/10"
                >
                  Mandatory Main Drive
                </span>
                {overview.mandatoryPolicy && (
                  <span
                    data-testid="hydra-mandatory-mirror-badge"
                    className={`px-2 py-0.5 text-[10px] font-mono uppercase rounded-xs border ${
                      overview.mandatoryPolicy.compliant
                        ? 'border-emerald-500/40 text-emerald-300 bg-emerald-500/10'
                        : 'border-amber-500/40 text-amber-300 bg-amber-500/10'
                    }`}
                  >
                    {overview.mandatoryPolicy.compliant
                      ? 'Mirror Compliant'
                      : `Mirror Missing: ${overview.mandatoryPolicy.missingMirrorCategories.join(', ') || 'unconfigured'}`}
                  </span>
                )}
                <span
                  data-testid="hydra-auto-backup-badge"
                  className="px-2 py-0.5 text-[10px] font-mono uppercase rounded-xs border border-violet-500/40 text-violet-300 bg-violet-500/10"
                >
                  Auto-Backup Linked ({overview.shardLinks?.length ?? 0})
                </span>
                {overview.capacityParity && (
                  <span
                    data-testid="hydra-third-mirror-badge"
                    className={`px-2 py-0.5 text-[10px] font-mono uppercase rounded-xs border ${
                      overview.capacityParity.thirdMirror.configured
                        ? 'border-emerald-500/40 text-emerald-300 bg-emerald-500/10'
                        : 'border-amber-500/40 text-amber-300 bg-amber-500/10'
                    }`}
                  >
                    3rd Physical Mirror ({overview.capacityParity.thirdMirror.shardCount} worker{overview.capacityParity.thirdMirror.shardCount === 1 ? '' : 's'})
                  </span>
                )}
                </>
              )}
            </div>
            <p className="text-xs font-mono text-[var(--atax-theme-text-muted)]">
              Unified dual-layout storage (Primary + Independent Mirror) · Last sync: {formatTimestamp(overview?.drive.lastSyncAt)}
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {overview && (
            <span
              data-testid="hydra-independence-badge"
              className={`inline-flex items-center gap-1.5 px-2.5 py-1 text-xs font-mono rounded-xs border ${
                overview.independence.independent
                  ? 'border-emerald-500/40 text-emerald-300 bg-emerald-500/10'
                  : 'border-rose-500/50 text-rose-300 bg-rose-500/10'
              }`}
            >
              {overview.independence.independent ? (
                <ShieldCheck className="w-3.5 h-3.5" />
              ) : (
                <ShieldAlert className="w-3.5 h-3.5" />
              )}
              {overview.independence.independent ? 'Providers Independent' : 'Independence Violation'}
            </span>
          )}

          <select
            aria-label="Sync Schedule"
            value={overview?.drive.syncScheduleMode || 'daily'}
            disabled={actionBusy}
            onChange={(e) => void handleScheduleChange(e.target.value as HydraSyncScheduleMode)}
            className="px-2.5 py-1.5 text-xs font-mono bg-[var(--atax-theme-canvas)] border border-[var(--atax-theme-node-border)] text-[var(--atax-theme-text)] rounded-xs"
          >
            <option value="manual">Schedule: Manual</option>
            <option value="daily">Schedule: Daily</option>
            <option value="three_times_daily">Schedule: 3x Daily</option>
          </select>

          <button
            type="button"
            data-testid="hydra-sync-now-btn"
            disabled={actionBusy}
            onClick={() => void handleSyncNow()}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-mono uppercase tracking-wider bg-[var(--atax-theme-accent)] text-[#140D0B] font-semibold rounded-xs cursor-pointer disabled:opacity-50"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${actionBusy ? 'animate-spin' : ''}`} />
            Sync Now
          </button>
        </div>
      </section>

      {overview?.laneTiles && overview.laneTiles.length > 0 && (
        <HydraMultiLanePanel
          laneTiles={overview.laneTiles}
          diversity={overview.multiLaneDiversity}
          unusableAccounts={overview.unusableAccounts || []}
          inventorySummary={overview.inventorySummary}
          intraDriveSummary={overview.intraDriveSummary}
          schedulerState={overview.schedulerState}
          twoPlaneHealth={overview.twoPlaneHealth}
          onRefresh={fetchOverview}
        />
      )}

      {error && (
        <div role="alert" className="p-3 border border-rose-500/50 bg-rose-500/10 text-rose-200 text-xs font-mono rounded-sm flex items-center gap-2">
          <AlertTriangle className="w-4 h-4 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      {overview?.capacityParity && overview.capacityParity.alerts.length > 0 && (
        <section
          data-testid="hydra-capacity-parity-alerts"
          className="p-3 border border-amber-500/50 bg-amber-500/10 text-amber-100 text-xs font-mono rounded-sm flex flex-col gap-2"
        >
          <div className="flex items-center justify-between gap-2">
            <span className="font-semibold uppercase tracking-wider flex items-center gap-1.5">
              <AlertTriangle className="w-4 h-4 text-amber-300 shrink-0" />
              Mirror Capacity Parity & Account Alerts (Primary: {overview.capacityParity.totalPrimaryGb} GB · Cloud Mirror: {overview.capacityParity.totalMirrorGb} GB)
            </span>
            {overview.capacityParity.totalDeficitGb > 0 && (
              <span className="px-2 py-0.5 text-[10px] rounded-xs border border-rose-400/50 bg-rose-500/20 text-rose-200">
                Deficit: {overview.capacityParity.totalDeficitGb} GB
              </span>
            )}
          </div>
          <ul className="list-disc pl-5 space-y-1">
            {overview.capacityParity.alerts.map((alert, idx) => (
              <li key={`${alert.code}-${idx}`}>{alert.message}</li>
            ))}
          </ul>
        </section>
      )}

      {actionMessage && (
        <div className="p-3 border border-emerald-500/40 bg-emerald-500/10 text-emerald-200 text-xs font-mono rounded-sm flex items-center gap-2">
          <CheckCircle2 className="w-4 h-4 shrink-0" />
          <span>{actionMessage}</span>
        </div>
      )}

      {overview && overview.warnings.length > 0 && (
        <section data-testid="hydra-warnings-panel" className="border border-amber-500/40 bg-amber-500/10 rounded-sm p-3 flex flex-col gap-1.5">
          <div className="flex items-center gap-2 text-xs font-mono font-semibold uppercase tracking-wider text-amber-200">
            <AlertTriangle className="w-4 h-4" />
            Hydrive Health & Parity Warnings ({overview.warnings.length})
          </div>
          {overview.warnings.map((w, i) => (
            <div key={`${w.code}-${i}`} className="text-xs font-mono text-amber-100/90 pl-6">
              <span className="uppercase text-[10px] px-1.5 py-0.5 mr-2 rounded-xs bg-black/30 border border-amber-400/30">
                {w.code}
              </span>
              {w.message}
            </div>
          ))}
        </section>
      )}

      {overview && (
        <section className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          {(['primary', 'mirror'] as const).map((role) => {
            const layout = overview.layouts[role];
            const shards = overview.shards[role];
            const summary = overview.capacity[role];
            const isPrimary = role === 'primary';
            const families = isPrimary
              ? overview.independence.primaryProviderFamilies
              : overview.independence.mirrorProviderFamilies;

            return (
              <div
                key={role}
                data-testid={`hydra-tile-${role}`}
                onClick={() => setEditingRole(role)}
                role="button"
                tabIndex={0}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    setEditingRole(role);
                  }
                }}
                className="text-left border border-[var(--atax-theme-node-border)] hover:border-[var(--atax-theme-accent)] transition-colors bg-[var(--atax-theme-canvas-panel)] rounded-sm p-5 cursor-pointer flex flex-col gap-4"
              >
                <div className="flex items-start justify-between gap-3">
                  <div>
                    <p className="text-[10px] font-mono uppercase tracking-widest text-[var(--atax-theme-text-muted)]">
                      {isPrimary ? 'Primary Storage Layout' : 'Independent Mirror Layout'}
                    </p>
                    <h2 className="font-display text-lg font-bold text-[var(--atax-theme-node-text)] mt-0.5">
                      {layout.label}
                    </h2>
                  </div>
                  <span className="px-2 py-1 text-[10px] font-mono uppercase border border-[var(--atax-theme-node-border)] text-[var(--atax-theme-accent)] rounded-xs">
                    Configure Shards
                  </span>
                </div>

                <div className="grid grid-cols-3 gap-3 border-y border-[var(--atax-theme-node-border)] py-3">
                  <div>
                    <p className="text-[10px] font-mono uppercase text-[var(--atax-theme-text-muted)]">Available</p>
                    <p className="text-sm font-mono font-bold text-[var(--atax-theme-node-text)] mt-0.5">
                      {formatBytes(summary.verifiedAvailableBytes)}
                    </p>
                    {summary.unknownCapacityShards > 0 && (
                      <p className="text-[10px] font-mono text-amber-300">
                        +{summary.unknownCapacityShards} unverified
                      </p>
                    )}
                  </div>
                  <div>
                    <p className="text-[10px] font-mono uppercase text-[var(--atax-theme-text-muted)]">Usable Parity</p>
                    <p className="text-sm font-mono font-bold text-[var(--atax-theme-node-text)] mt-0.5">
                      {formatBytes(overview.capacity.usableAvailableBytes)}
                    </p>
                    <p className="text-[10px] font-mono text-[var(--atax-theme-text-muted)]">
                      {overview.capacity.parityStatus}
                    </p>
                  </div>
                  <div>
                    <p className="text-[10px] font-mono uppercase text-[var(--atax-theme-text-muted)]">Accounts / Shards</p>
                    <p className="text-sm font-mono font-bold text-[var(--atax-theme-node-text)] mt-0.5">
                      {summary.connectedAccountCount} / {summary.totalShards}
                    </p>
                    <p className="text-[10px] font-mono text-[var(--atax-theme-text-muted)]">
                      {summary.healthyWritableShards} healthy
                    </p>
                  </div>
                </div>

                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                  {(['git', 'bucket', 'database', 'physical'] as const).map((cat) => {
                    const catShards = shards.filter((s) => s.category === cat);
                    const MetaIcon = CATEGORY_META[cat].icon;
                    return (
                      <div
                        key={cat}
                        className="p-2.5 rounded-xs border border-[var(--atax-theme-node-border)] bg-[var(--atax-theme-canvas)]"
                      >
                        <div className="flex items-center gap-1.5 text-xs font-mono font-semibold text-[var(--atax-theme-node-text)]">
                          <MetaIcon className="w-3.5 h-3.5 text-[var(--atax-theme-accent)]" />
                          {CATEGORY_META[cat].label}
                        </div>
                        <p className="text-[11px] font-mono text-[var(--atax-theme-text-muted)] mt-1">
                          {catShards.length} shard{catShards.length === 1 ? '' : 's'}
                        </p>
                      </div>
                    );
                  })}
                </div>

                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="text-[10px] font-mono uppercase text-[var(--atax-theme-text-muted)] mr-1">
                    Providers:
                  </span>
                  {families.length === 0 ? (
                    <span className="text-[11px] font-mono text-[var(--atax-theme-text-muted)]">None configured</span>
                  ) : (
                    families.map((fam) => (
                      <span
                        key={fam}
                        className="px-2 py-0.5 text-[10px] font-mono uppercase rounded-xs border border-[var(--atax-theme-node-border)] bg-[var(--atax-theme-canvas)] text-[var(--atax-theme-text)]"
                      >
                        {fam}
                      </span>
                    ))
                  )}
                </div>
              </div>
            );
          })}
        </section>
      )}

      {overview && (
        <section className="border border-[var(--atax-theme-node-border)] bg-[var(--atax-theme-canvas-panel)] rounded-sm p-4">
          <h3 className="font-display text-xs font-bold uppercase tracking-wider text-[var(--atax-theme-node-text)] mb-3">
            Category Capacity Parity & Automatic Placement
          </h3>
          <div className="grid grid-cols-1 md:grid-cols-4 gap-3">
            {(['git', 'bucket', 'database', 'physical'] as const).map((cat) => {
              const p = overview.capacity.categoryParity[cat];
              const MetaIcon = CATEGORY_META[cat].icon;
              return (
                <div
                  key={cat}
                  className="p-3 border border-[var(--atax-theme-node-border)] bg-[var(--atax-theme-canvas)] rounded-xs flex flex-col gap-1.5"
                >
                  <div className="flex items-center justify-between">
                    <span className="inline-flex items-center gap-1.5 text-xs font-mono font-bold text-[var(--atax-theme-node-text)]">
                      <MetaIcon className="w-3.5 h-3.5 text-[var(--atax-theme-accent)]" />
                      {CATEGORY_META[cat].label}
                    </span>
                    <span className="text-[10px] font-mono uppercase px-1.5 py-0.5 rounded-xs border border-[var(--atax-theme-node-border)] text-[var(--atax-theme-text-muted)]">
                      {p.status.replace(/_/g, ' ')}
                    </span>
                  </div>
                  <p className="text-[11px] font-mono text-[var(--atax-theme-text-muted)]">
                    {CATEGORY_META[cat].hint}
                  </p>
                  <div className="text-[11px] font-mono flex justify-between pt-1 border-t border-[var(--atax-theme-node-border)]">
                    <span>Primary: {formatBytes(p.primaryAvailableBytes)}</span>
                    <span>Mirror: {formatBytes(p.mirrorAvailableBytes)}</span>
                  </div>
                </div>
              );
            })}
          </div>
        </section>
      )}

      {/* Consolidated Vault Storage & Database Accounts */}
      {overview && (
        <section
          data-testid="hydra-consolidated-accounts"
          className="border border-[var(--atax-theme-node-border)] bg-[var(--atax-theme-canvas-panel)] rounded-sm p-4"
        >
          <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
            <div>
              <h3 className="font-display text-xs font-bold uppercase tracking-wider text-[var(--atax-theme-node-text)]">
                Consolidated Storage &amp; Database Accounts
              </h3>
              <p className="text-[11px] text-[var(--atax-theme-text-muted)]">
                All Vault-connected Git, Bucket, Database (Supabase, Neon, Turso, SQL/NoSQL), and Physical accounts unified for Hydrive shard assignment.
              </p>
            </div>
            <span className="text-[11px] font-mono text-[var(--atax-theme-text-muted)]">
              {vaultAccounts.length} Vault account{vaultAccounts.length === 1 ? '' : 's'}
            </span>
          </div>
          {vaultAccounts.length === 0 ? (
            <div className="text-xs text-[var(--atax-theme-text-muted)] border border-dashed border-[var(--atax-theme-node-border)] rounded-sm p-3">
              Connect Git, Bucket, or Database accounts (Supabase, Neon, Turso, Backblaze B2, Cloudflare R2, Tigris, GitHub, GitLab) in Settings Vault to assign them directly as Primary or Mirror shards.
            </div>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-2.5">
              {vaultAccounts.map((acct) => {
                const defaultHydra = acct.hydraProviders[0];
                const assignAccount = (role: HydraLayoutRole) => {
                  if (defaultHydra) {
                    setFormCategory(defaultHydra.category);
                    setFormProvider(defaultHydra.provider);
                  }
                  setFormAccountAlias(acct.accountAlias);
                  setEditingRole(role);
                };
                return (
                  <div
                    key={acct.accountId || `${acct.vaultProvider}-${acct.accountAlias}`}
                    className="border border-[var(--atax-theme-node-border)] bg-[var(--atax-theme-canvas)] rounded-sm p-3 flex flex-col justify-between gap-2"
                  >
                    <div>
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-xs font-semibold text-[var(--atax-theme-node-text)] truncate">
                          {acct.label}
                        </span>
                        <span className="text-[10px] font-mono uppercase px-1.5 py-0.5 rounded-xs border border-[var(--atax-theme-node-border)] text-[var(--atax-theme-text-muted)]">
                          {acct.categories.join(' · ')}
                        </span>
                      </div>
                      <div className="text-[11px] font-mono text-[var(--atax-theme-text-muted)] truncate mt-0.5">
                        {acct.vaultProvider} · alias: {acct.accountAlias}
                      </div>
                    </div>
                    <div className="flex items-center gap-1.5 pt-1">
                      <button
                        type="button"
                        onClick={() => assignAccount('primary')}
                        className="flex-1 text-[10px] font-mono uppercase px-2 py-1 rounded-xs border border-[var(--atax-theme-node-border)] hover:border-amber-400 text-[var(--atax-theme-node-text)]"
                      >
                        + Primary
                      </button>
                      <button
                        type="button"
                        onClick={() => assignAccount('mirror')}
                        className="flex-1 text-[10px] font-mono uppercase px-2 py-1 rounded-xs border border-[var(--atax-theme-node-border)] hover:border-sky-400 text-[var(--atax-theme-node-text)]"
                      >
                        + Mirror
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </section>
      )}

      {overview && (
        <section className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          <div className="border border-[var(--atax-theme-node-border)] bg-[var(--atax-theme-canvas-panel)] rounded-sm p-4">
            <h3 className="font-display text-xs font-bold uppercase tracking-wider text-[var(--atax-theme-node-text)] mb-3 flex items-center gap-2">
              <Clock className="w-3.5 h-3.5 text-[var(--atax-theme-accent)]" />
              Recent Synchronization Runs
            </h3>
            {overview.recentSyncRuns.length === 0 ? (
              <p className="text-xs font-mono text-[var(--atax-theme-text-muted)]">No synchronization runs recorded yet.</p>
            ) : (
              <div className="flex flex-col gap-2">
                {overview.recentSyncRuns.slice(0, 6).map((run) => (
                  <div
                    key={run.runId}
                    className="p-2.5 border border-[var(--atax-theme-node-border)] bg-[var(--atax-theme-canvas)] rounded-xs text-xs font-mono flex items-center justify-between gap-2"
                  >
                    <div>
                      <span className="uppercase font-semibold text-[var(--atax-theme-node-text)]">
                        {run.triggerType}
                      </span>{' '}
                      · <span className="text-[var(--atax-theme-text-muted)]">{run.status}</span>
                      <div className="text-[11px] text-[var(--atax-theme-text-muted)]">
                        Scanned {run.assetsScanned} · Verified {run.assetsVerified} · Synced {run.assetsSynced} · Failed {run.assetsFailed}
                      </div>
                    </div>
                    <span className="text-[10px] text-[var(--atax-theme-text-muted)] shrink-0">
                      {formatTimestamp(run.startedAt)}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </div>

          <div
            data-testid="hydra-asset-search-panel"
            className="border border-[var(--atax-theme-node-border)] bg-[var(--atax-theme-canvas-panel)] rounded-sm p-4 md:col-span-2"
          >
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 mb-3">
              <h3 className="font-display text-xs font-bold uppercase tracking-wider text-[var(--atax-theme-node-text)] flex items-center gap-2">
                <Search className="w-3.5 h-3.5 text-[var(--atax-theme-accent)]" />
                Hydrive Asset Search (Fuzzy &amp; Similarity)
              </h3>
              <div className="flex flex-wrap items-center gap-1.5 text-[10px] font-mono">
                {(['all', 'document', 'repo', 'script', 'media'] as const).map((tag) => (
                  <button
                    key={tag}
                    type="button"
                    onClick={() => setAssetTagFilter(tag)}
                    className={`px-2 py-0.5 rounded-xs border uppercase cursor-pointer ${
                      assetTagFilter === tag
                        ? 'border-[var(--atax-theme-accent)] text-[var(--atax-theme-accent)] bg-[var(--atax-theme-canvas)]'
                        : 'border-[var(--atax-theme-node-border)] text-[var(--atax-theme-text-muted)]'
                    }`}
                  >
                    {tag === 'all' ? 'All' : tag === 'repo' ? 'Repos / Folders' : `${tag}s`}
                  </button>
                ))}
              </div>
            </div>
            <div className="relative mb-3">
              <Search className="w-3.5 h-3.5 text-[var(--atax-theme-text-muted)] absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                data-testid="hydra-asset-search-input"
                value={assetSearchQuery}
                onChange={(e) => setAssetSearchQuery(e.target.value)}
                placeholder="Search documents, resumes, repos, scripts, or media (typo-tolerant & similarity match)..."
                className="w-full pl-8 pr-3 py-2 text-xs font-mono border border-[var(--atax-theme-node-border)] bg-[var(--atax-theme-canvas)] text-[var(--atax-theme-node-text)] rounded-xs focus:outline-none focus:border-[var(--atax-theme-accent)]"
              />
            </div>
            {assetSearchHits.length === 0 ? (
              <p className="text-xs font-mono text-[var(--atax-theme-text-muted)]">
                {assetSearchQuery.trim()
                  ? `No matching Hydrive assets for "${assetSearchQuery.trim()}".`
                  : 'No protected assets stored yet.'}
              </p>
            ) : (
              <div className="flex flex-col gap-2 max-h-80 overflow-y-auto">
                {assetSearchHits.map((hit) => (
                  <div
                    key={hit.assetId}
                    data-testid="hydra-asset-search-hit"
                    className="p-2.5 border border-[var(--atax-theme-node-border)] bg-[var(--atax-theme-canvas)] rounded-xs text-xs font-mono flex flex-col sm:flex-row sm:items-center justify-between gap-2"
                  >
                    <div className="min-w-0">
                      <div className="flex items-center gap-2 flex-wrap">
                        <FileText className="w-3.5 h-3.5 text-[var(--atax-theme-accent)] shrink-0" />
                        <span className="text-[var(--atax-theme-node-text)] font-semibold truncate">
                          {hit.logicalPath}
                        </span>
                        {assetSearchQuery.trim() && (
                          <span className="px-1.5 py-0.5 text-[10px] rounded-xs border border-emerald-500/40 bg-emerald-500/10 text-emerald-300">
                            {Math.round(hit.score * 100)}% · {hit.matchReasons.join(', ')}
                          </span>
                        )}
                      </div>
                      <div className="flex flex-wrap items-center gap-1 mt-1">
                        {hit.tags.slice(0, 5).map((t) => (
                          <span
                            key={t}
                            className="px-1.5 py-0.5 text-[10px] rounded-xs border border-[var(--atax-theme-node-border)] text-[var(--atax-theme-text-muted)]"
                          >
                            #{t}
                          </span>
                        ))}
                      </div>
                    </div>
                    <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                      <button
                        type="button"
                        onClick={() => void handleOpenAssetViewer(hit.assetId)}
                        className="px-2 py-1 text-[10px] uppercase border border-[var(--atax-theme-accent)] text-[var(--atax-theme-accent)] rounded-xs cursor-pointer inline-flex items-center gap-1"
                      >
                        <Eye className="w-3 h-3" />
                        View
                      </button>
                      {hit.primaryUrl && (
                        <a
                          href={hit.primaryUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="px-2 py-1 text-[10px] uppercase border border-sky-500/40 text-sky-300 rounded-xs inline-flex items-center gap-1 hover:bg-sky-500/10"
                        >
                          <ExternalLink className="w-3 h-3" />
                          Primary
                        </a>
                      )}
                      {hit.mirrorUrl && (
                        <a
                          href={hit.mirrorUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="px-2 py-1 text-[10px] uppercase border border-emerald-500/40 text-emerald-300 rounded-xs inline-flex items-center gap-1 hover:bg-emerald-500/10"
                        >
                          <ExternalLink className="w-3 h-3" />
                          Mirror
                        </a>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>

          <div className="border border-[var(--atax-theme-node-border)] bg-[var(--atax-theme-canvas-panel)] rounded-sm p-4">
            <h3 className="font-display text-xs font-bold uppercase tracking-wider text-[var(--atax-theme-node-text)] mb-3 flex items-center gap-2">
              <RotateCcw className="w-3.5 h-3.5 text-[var(--atax-theme-accent)]" />
              Recoverable Tombstones & Protected Assets
            </h3>
            {overview.tombstones.filter((t) => t.mirrorDeleteStatus === 'retained').length === 0 ? (
              <p className="text-xs font-mono text-[var(--atax-theme-text-muted)]">
                {overview.assets.length} tracked asset(s) · No retained tombstones awaiting purge or restore.
              </p>
            ) : (
              <div className="flex flex-col gap-2">
                {overview.tombstones
                  .filter((t) => t.mirrorDeleteStatus === 'retained')
                  .map((t) => (
                    <div
                      key={t.tombstoneId}
                      className="p-2.5 border border-[var(--atax-theme-node-border)] bg-[var(--atax-theme-canvas)] rounded-xs text-xs font-mono flex items-center justify-between gap-2"
                    >
                      <div>
                        <div className="text-[var(--atax-theme-node-text)]">{t.logicalPath}</div>
                        <div className="text-[10px] text-[var(--atax-theme-text-muted)]">
                          Retained on mirror until {formatTimestamp(t.retainUntil)}
                        </div>
                      </div>
                      <button
                        type="button"
                        disabled={actionBusy}
                        onClick={() => void handleRestoreAsset(t.assetId)}
                        className="px-2 py-1 text-[10px] uppercase border border-[var(--atax-theme-accent)] text-[var(--atax-theme-accent)] rounded-xs cursor-pointer"
                      >
                        Restore
                      </button>
                    </div>
                  ))}
              </div>
            )}
          </div>
        </section>
      )}

      {overview && editingRole && (
        <div
          data-testid="hydra-shard-modal"
          className="fixed inset-0 z-50 bg-black/70 flex items-center justify-center p-4"
        >
          <div className="w-full max-w-3xl max-h-[90vh] overflow-y-auto border border-[var(--atax-theme-node-border)] bg-[var(--atax-theme-canvas-panel)] rounded-sm p-5 flex flex-col gap-4 shadow-xl">
            <div className="flex items-center justify-between border-b border-[var(--atax-theme-node-border)] pb-3">
              <div>
                <h2 className="font-display text-base font-bold uppercase tracking-wider text-[var(--atax-theme-node-text)]">
                  Configure {editingRole === 'primary' ? 'Primary Hydrive' : 'Independent Mirror'} Shards
                </h2>
                <p className="text-xs font-mono text-[var(--atax-theme-text-muted)]">
                  Vault account references only — raw credentials are never persisted or exposed.
                </p>
              </div>
              <button
                type="button"
                aria-label="Close shard configuration"
                onClick={() => setEditingRole(null)}
                className="p-1 text-[var(--atax-theme-text-muted)] hover:text-[var(--atax-theme-node-text)] cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="flex flex-col gap-2">
              <h3 className="text-xs font-mono uppercase text-[var(--atax-theme-text-muted)]">
                Configured Shards ({(overview.shards[editingRole] || []).length})
              </h3>
              {(overview.shards[editingRole] || []).length === 0 ? (
                <p className="text-xs font-mono text-[var(--atax-theme-text-muted)]">
                  No shards configured for {editingRole} yet. Add one below.
                </p>
              ) : (
                (overview.shards[editingRole] || []).map((shard) => (
                  <div
                    key={shard.shardId}
                    className="p-3 border border-[var(--atax-theme-node-border)] bg-[var(--atax-theme-canvas)] rounded-xs flex items-center justify-between gap-3 text-xs font-mono"
                  >
                    <div>
                      <div className="font-semibold text-[var(--atax-theme-node-text)]">
                        [{shard.category.toUpperCase()}] {shard.provider} · {shard.targetNamespace}
                      </div>
                      <div className="text-[11px] text-[var(--atax-theme-text-muted)]">
                        {shard.category === 'physical'
                          ? `Worker: ${shard.workerId}`
                          : `Account: ${shard.accountAlias || shard.credentialRef}`}{' '}
                        · Health: {shard.healthStatus} · Available: {formatBytes(shard.quotaAvailableBytes)} ({shard.capacityStatus})
                      </div>
                    </div>
                    <button
                      type="button"
                      disabled={actionBusy}
                      onClick={() => void handleDeleteShard(shard.shardId)}
                      className="p-1.5 text-rose-300 hover:bg-rose-500/10 rounded-xs cursor-pointer"
                      title="Remove shard"
                    >
                      <Trash2 className="w-4 h-4" />
                    </button>
                  </div>
                ))
              )}
            </div>

            <form onSubmit={handleAddShard} className="border-t border-[var(--atax-theme-node-border)] pt-4 flex flex-col gap-3">
              <h3 className="text-xs font-mono uppercase text-[var(--atax-theme-text-muted)] flex items-center gap-1.5">
                <Plus className="w-3.5 h-3.5" /> Add Account / Shard to {editingRole}
              </h3>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <label className="flex flex-col gap-1 text-xs font-mono">
                  <span className="text-[var(--atax-theme-text-muted)]">Category</span>
                  <select
                    value={formCategory}
                    onChange={(e) => setFormCategory(e.target.value as HydraCategory)}
                    className="px-2.5 py-1.5 bg-[var(--atax-theme-canvas)] border border-[var(--atax-theme-node-border)] rounded-xs"
                  >
                    <option value="git">Git (Repos, code, docs)</option>
                    <option value="bucket">Bucket (Large media & binaries)</option>
                    <option value="physical">Physical (ATAX Remote worker)</option>
                  </select>
                </label>

                <label className="flex flex-col gap-1 text-xs font-mono">
                  <span className="text-[var(--atax-theme-text-muted)]">Provider</span>
                  <select
                    value={formProvider}
                    onChange={(e) => setFormProvider(e.target.value)}
                    className="px-2.5 py-1.5 bg-[var(--atax-theme-canvas)] border border-[var(--atax-theme-node-border)] rounded-xs"
                  >
                    {providersForCategory.map((p) => {
                      const blocked = p.category !== 'physical' && oppositeFamilies.has(p.family);
                      return (
                        <option key={p.provider} value={p.provider} disabled={blocked}>
                          {p.label} {blocked ? '(Used by opposite layout — blocked by H1)' : ''}
                        </option>
                      );
                    })}
                  </select>
                </label>

                {formCategory === 'physical' ? (
                  <label className="flex flex-col gap-1 text-xs font-mono">
                    <span className="text-[var(--atax-theme-text-muted)]">ATAX Remote Worker ID</span>
                    <input
                      type="text"
                      required
                      list="hydra-remote-workers"
                      value={formWorkerId}
                      onChange={(e) => setFormWorkerId(e.target.value)}
                      placeholder="e.g. linux-todadjp-hunter"
                      className="px-2.5 py-1.5 bg-[var(--atax-theme-canvas)] border border-[var(--atax-theme-node-border)] rounded-xs"
                    />
                    <datalist id="hydra-remote-workers">
                      {overview.remoteWorkers
                        .filter((w) => !oppositeWorkers.has(w.workerId.toLowerCase()))
                        .map((w) => (
                          <option key={w.workerId} value={w.workerId}>
                            {w.displayName} ({w.platform}{w.online ? ', online' : ', offline'})
                          </option>
                        ))}
                    </datalist>
                  </label>
                ) : (
                  <label className="flex flex-col gap-1 text-xs font-mono">
                    <span className="text-[var(--atax-theme-text-muted)]">Vault Account Alias</span>
                    <input
                      type="text"
                      required
                      list="hydra-connected-accounts"
                      value={formAccountAlias}
                      onChange={(e) => setFormAccountAlias(e.target.value)}
                      placeholder="e.g. DINILMUSICK or TODADJP"
                      className="px-2.5 py-1.5 bg-[var(--atax-theme-canvas)] border border-[var(--atax-theme-node-border)] rounded-xs"
                    />
                    <datalist id="hydra-connected-accounts">
                      {overview.connectedAccounts
                        .filter((a) => a.provider === formProvider)
                        .map((a) => (
                          <option key={`${a.provider}-${a.accountAlias}`} value={a.accountAlias}>
                            {a.label}
                          </option>
                        ))}
                    </datalist>
                  </label>
                )}

                <label className="flex flex-col gap-1 text-xs font-mono">
                  <span className="text-[var(--atax-theme-text-muted)]">
                    {formCategory === 'git'
                      ? 'Repository (owner/repo)'
                      : formCategory === 'bucket'
                        ? 'Bucket Name'
                        : 'Rooted Directory Path'}
                  </span>
                  <input
                    type="text"
                    required
                    value={formTargetNamespace}
                    onChange={(e) => setFormTargetNamespace(e.target.value)}
                    placeholder={
                      formCategory === 'git'
                        ? 'owner/hydrive-git-shard'
                        : formCategory === 'bucket'
                          ? 'hydrive-bucket-01'
                          : '/srv/hydrive/shard-a'
                    }
                    className="px-2.5 py-1.5 bg-[var(--atax-theme-canvas)] border border-[var(--atax-theme-node-border)] rounded-xs"
                  />
                </label>

                <label className="flex flex-col gap-1 text-xs font-mono">
                  <span className="text-[var(--atax-theme-text-muted)]">Base Path Prefix (optional)</span>
                  <input
                    type="text"
                    value={formBasePath}
                    onChange={(e) => setFormBasePath(e.target.value)}
                    placeholder="e.g. hydrive"
                    className="px-2.5 py-1.5 bg-[var(--atax-theme-canvas)] border border-[var(--atax-theme-node-border)] rounded-xs"
                  />
                </label>

                <label className="flex flex-col gap-1 text-xs font-mono">
                  <span className="text-[var(--atax-theme-text-muted)]">Verified Quota (GB, leave blank if unknown)</span>
                  <input
                    type="number"
                    min="0"
                    step="any"
                    value={formQuotaGb}
                    onChange={(e) => setFormQuotaGb(e.target.value)}
                    placeholder="Leave blank if unverified"
                    className="px-2.5 py-1.5 bg-[var(--atax-theme-canvas)] border border-[var(--atax-theme-node-border)] rounded-xs"
                  />
                </label>
              </div>

              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setEditingRole(null)}
                  className="px-3 py-1.5 text-xs font-mono border border-[var(--atax-theme-node-border)] rounded-xs cursor-pointer"
                >
                  Close
                </button>
                <button
                  type="submit"
                  disabled={actionBusy}
                  className="px-3 py-1.5 text-xs font-mono uppercase tracking-wider bg-[var(--atax-theme-accent)] text-[#140D0B] font-semibold rounded-xs cursor-pointer disabled:opacity-50"
                >
                  Save Shard
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {(viewerAsset || viewerLoading || viewerError) && (
        <div
          data-testid="hydra-asset-viewer-modal"
          className="fixed inset-0 z-50 bg-black/75 flex items-center justify-center p-4"
        >
          <div className="w-full max-w-4xl max-h-[90vh] overflow-y-auto border border-[var(--atax-theme-node-border)] bg-[var(--atax-theme-canvas-panel)] rounded-sm p-5 flex flex-col gap-3 shadow-xl">
            <div className="flex items-center justify-between border-b border-[var(--atax-theme-node-border)] pb-3">
              <div className="min-w-0">
                <h2 className="font-display text-sm font-bold uppercase tracking-wider text-[var(--atax-theme-node-text)] truncate">
                  {viewerAsset?.asset?.logicalPath || 'Hydrive Asset Viewer'}
                </h2>
                {viewerAsset && (
                  <p className="text-[11px] font-mono text-[var(--atax-theme-text-muted)]">
                    {viewerAsset.asset.mimeType || 'application/octet-stream'} · Served from {viewerAsset.servedFromRole || 'primary'} ({viewerAsset.provider || 'shard'})
                    {viewerAsset.healedShards && viewerAsset.healedShards.length > 0
                      ? ` · Auto-healed ${viewerAsset.healedShards.length} shard(s)`
                      : ''}
                  </p>
                )}
              </div>
              <button
                type="button"
                onClick={() => {
                  setViewerAsset(null);
                  setViewerError(null);
                }}
                className="p-1 text-[var(--atax-theme-text-muted)] hover:text-[var(--atax-theme-node-text)] cursor-pointer"
                aria-label="Close asset viewer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            {viewerLoading && (
              <p className="text-xs font-mono text-[var(--atax-theme-text-muted)]">Loading verified asset from Hydrive...</p>
            )}
            {viewerError && (
              <p className="text-xs font-mono text-rose-400">{viewerError}</p>
            )}
            {viewerAsset && (
              <>
                <div className="flex flex-wrap items-center gap-2 text-xs font-mono">
                  {(viewerAsset.primaryUrl || viewerAsset.links?.primary?.url) && (
                    <a
                      href={viewerAsset.primaryUrl || viewerAsset.links?.primary?.url || '#'}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="px-2.5 py-1 rounded-xs border border-sky-500/50 bg-sky-500/10 text-sky-300 inline-flex items-center gap-1.5"
                    >
                      <ExternalLink className="w-3.5 h-3.5" />
                      Open in Primary Drive ({viewerAsset.links?.primary?.provider || 'Primary'})
                    </a>
                  )}
                  {(viewerAsset.mirrorUrl || viewerAsset.links?.mirror?.url) && (
                    <a
                      href={viewerAsset.mirrorUrl || viewerAsset.links?.mirror?.url || '#'}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="px-2.5 py-1 rounded-xs border border-emerald-500/50 bg-emerald-500/10 text-emerald-300 inline-flex items-center gap-1.5"
                    >
                      <ExternalLink className="w-3.5 h-3.5" />
                      Open in Mirror Drive ({viewerAsset.links?.mirror?.provider || 'Mirror'})
                    </a>
                  )}
                  {viewerAsset.links?.physicalMirrors?.map((pm, idx) => (
                    <span
                      key={idx}
                      className="px-2.5 py-1 rounded-xs border border-amber-500/40 bg-amber-500/10 text-amber-200"
                    >
                      3rd Physical Mirror: {pm.url || pm.label}
                    </span>
                  ))}
                </div>
                {viewerAsset.contentText !== null ? (
                  <pre className="p-3 rounded-xs border border-[var(--atax-theme-node-border)] bg-[var(--atax-theme-canvas)] text-xs font-mono text-[var(--atax-theme-node-text)] overflow-x-auto max-h-[55vh] whitespace-pre-wrap">
                    {viewerAsset.contentText}
                  </pre>
                ) : viewerAsset.asset.mimeType?.startsWith('image/') ? (
                  <img
                    src={`data:${viewerAsset.asset.mimeType};base64,${viewerAsset.contentBase64}`}
                    alt={viewerAsset.asset.logicalPath}
                    className="max-h-[55vh] object-contain rounded-xs border border-[var(--atax-theme-node-border)]"
                  />
                ) : viewerAsset.asset.mimeType === 'application/pdf' ? (
                  <iframe
                    title={viewerAsset.asset.logicalPath}
                    src={`data:application/pdf;base64,${viewerAsset.contentBase64}`}
                    className="w-full h-[55vh] rounded-xs border border-[var(--atax-theme-node-border)] bg-white"
                  />
                ) : (
                  <div className="p-4 rounded-xs border border-[var(--atax-theme-node-border)] bg-[var(--atax-theme-canvas)] text-xs font-mono text-[var(--atax-theme-text-muted)]">
                    Binary asset verified (SHA-256: {viewerAsset.asset.sha256Checksum?.slice(0, 16)}…). Use the Primary or Mirror Drive links above to open or download directly.
                  </div>
                )}
              </>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
