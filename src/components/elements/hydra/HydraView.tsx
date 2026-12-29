import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Clock,
  Database,
  ExternalLink,
  Eye,
  FileText,
  Folder,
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
  type HydraCatalogueAccountOption,
  type HydraCatalogueBindingRecord,
  type HydraCatalogueConnectionStatus,
  HydraShardRecord,
  HydraSyncScheduleMode,
} from '../../../../shared/elements/hydra/contract.mjs';
import {
  type HydraLaneTileData,
  type HydraMultiLaneDiversityData,
  type HydraUnusableAccountItem,
  type HydraInventorySummaryData,
  type HydraIntraDriveSummaryData,
  type HydraSchedulerStateData,
  type HydraTwoPlaneHealthData,
} from './HydraMultiLanePanel';
import {
  ConstellationTileGrid,
  type ConstellationMenuGroup,
  type ConstellationMenuItem,
} from '../../ConstellationTileGrid';
import { shortConstellationLabel } from '../../../utils/constellationLayout';
import { BaseTransparentWidget } from '../../ui/BaseTransparentWidget';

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
  folders: Array<{
    folderId: string;
    driveId: string;
    ownerSubject: string;
    logicalPath: string;
    defaultCategory: HydraCategory | null;
    sensitivity: string;
    backendNamespaceMap: Record<string, unknown>;
    createdAt: string;
    updatedAt: string;
  }>;
  assets: Array<{
    assetId: string;
    logicalPath: string;
    folderPath: string;
    filename: string;
    mimeType: string;
    classificationCategory: HydraCategory;
    protectionStatus: string;
    sizeBytes: number;
    sensitivity: string;
    primaryShardId: string | null;
    primaryObjectKey: string | null;
    mirrorShardId: string | null;
    mirrorObjectKey: string | null;
    sha256Checksum: string;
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
  catalogueBinding?: HydraCatalogueBindingRecord | null;
  eligibleCatalogueAccounts?: HydraCatalogueAccountOption[];
  catalogueStatus?: {
    state: HydraCatalogueConnectionStatus;
    routingActive: boolean;
    parityVerified: boolean;
    source: 'external_catalogue' | 'control_plane';
    lastVerifiedAt: string | null;
  };
}

interface HydraViewProps {
  refreshTick?: number;
  onLoadingChange?: (loading: boolean) => void;
  overlayTopOffsetPx?: number;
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

export function HydraView({ refreshTick = 0, onLoadingChange, overlayTopOffsetPx = 74 }: HydraViewProps) {
  const [overview, setOverview] = useState<HydraOverviewPayload | null>(null);
  const [viewMode, setViewMode] = useState<'explorer' | 'visualizer'>('explorer');
  const [newFolderPath, setNewFolderPath] = useState('');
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
  const [catalogueProvider, setCatalogueProvider] = useState<'supabase_db' | 'neon'>('supabase_db');
  const [catalogueAccountAlias, setCatalogueAccountAlias] = useState<string>('');
  const [catalogueDatabaseRef, setCatalogueDatabaseRef] = useState<string>('');
  const [catalogueBootstrapAuthorized, setCatalogueBootstrapAuthorized] = useState<boolean>(false);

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

  const handleCreateFolder = async (event: React.FormEvent) => {
    event.preventDefault();
    const logicalPath = newFolderPath.trim().replace(/^\/+|\/+$/g, '');
    if (!logicalPath) return;
    setActionBusy(true);
    setError(null);
    setActionMessage(null);
    try {
      const resp = await fetch('/api/hydra/folders', {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ logicalPath, sensitivity: 'standard' }),
      });
      const data = await resp.json().catch(() => ({}));
      if (!resp.ok || !data.ok) throw new Error(data.error || `Folder creation failed (HTTP ${resp.status}).`);
      setNewFolderPath('');
      setActionMessage(`Folder ${data.folder.logicalPath} created.`);
      await fetchOverview();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Folder creation failed.');
    } finally {
      setActionBusy(false);
    }
  };

  const catalogueAccountOptions = useMemo<HydraCatalogueAccountOption[]>(() => {
    const merged: HydraCatalogueAccountOption[] = [...(overview?.eligibleCatalogueAccounts || [])];
    const seen = new Set(merged.map((a) => `${a.provider}:${a.accountAlias.toLowerCase()}`));
    for (const acct of vaultAccounts) {
      for (const hp of acct.hydraProviders || []) {
        if (hp.provider !== 'supabase_db' && hp.provider !== 'neon') continue;
        const key = `${hp.provider}:${acct.accountAlias.toLowerCase()}`;
        if (seen.has(key)) continue;
        seen.add(key);
        merged.push({
          provider: hp.provider as 'supabase_db' | 'neon',
          vaultProvider: hp.provider === 'neon' ? 'neon' : 'supabase',
          accountAlias: acct.accountAlias,
          providerAccountId: acct.accountId || null,
          label: acct.label || `${hp.label} (${acct.accountAlias})`,
          boundToDriveId: null,
          availableForBinding: String(acct.status || 'active').toLowerCase() === 'active',
        });
      }
    }
    return merged;
  }, [overview?.eligibleCatalogueAccounts, vaultAccounts]);

  const handleBindCatalogue = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!catalogueAccountAlias.trim()) return;
    setActionBusy(true);
    setError(null);
    setActionMessage(null);
    try {
      const matched = catalogueAccountOptions.find(
        (a) => a.provider === catalogueProvider && a.accountAlias === catalogueAccountAlias.trim()
      );
      const resp = await fetch('/api/hydra/catalogue/bind', {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          provider: catalogueProvider,
          accountAlias: catalogueAccountAlias.trim(),
          providerAccountId: matched?.providerAccountId ?? null,
          externalDatabaseRef: catalogueDatabaseRef.trim() || null,
        }),
      });
      const data = await resp.json().catch(() => ({}));
      if (!resp.ok || !data.ok) {
        throw new Error(data.error || `Catalogue account binding failed (HTTP ${resp.status}).`);
      }
      setCatalogueBootstrapAuthorized(false);
      setActionMessage(`Bound ${catalogueProvider === 'neon' ? 'Neon' : 'Supabase'} account "${catalogueAccountAlias.trim()}" (status: ${data.binding?.connectionStatus || 'awaiting_database'}).`);
      await fetchOverview();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Catalogue binding failed.');
    } finally {
      setActionBusy(false);
    }
  };

  const handleBootstrapCatalogue = async () => {
    if (!catalogueBootstrapAuthorized) {
      setError('Check the explicit authorization box before bootstrapping an external catalogue database.');
      return;
    }
    setActionBusy(true);
    setError(null);
    setActionMessage(null);
    try {
      const ref = (catalogueDatabaseRef.trim() || overview?.catalogueBinding?.externalDatabaseRef || '').trim();
      const resp = await fetch('/api/hydra/catalogue/bootstrap', {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          authorized: true,
          externalDatabaseRef: ref || undefined,
        }),
      });
      const data = await resp.json().catch(() => ({}));
      if (!resp.ok || !data.ok) {
        throw new Error(data.error || `Catalogue bootstrap failed (HTTP ${resp.status}).`);
      }
      setCatalogueBootstrapAuthorized(false);
      setActionMessage(`External catalogue bootstrapped and verified (schema v${data.bootstrap?.schemaVersion ?? 1}).`);
      await fetchOverview();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Catalogue bootstrap failed.');
    } finally {
      setActionBusy(false);
    }
  };

  const handleVerifyCatalogue = async () => {
    setActionBusy(true);
    setError(null);
    setActionMessage(null);
    try {
      const resp = await fetch('/api/hydra/catalogue/verify', {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      });
      const data = await resp.json().catch(() => ({}));
      if (!resp.ok || !data.ok) {
        throw new Error(data.error || `Catalogue verification failed (HTTP ${resp.status}).`);
      }
      if (data.verification?.verified) {
        setActionMessage(`Catalogue verified (${data.verification.counts?.folders ?? 0} folders, ${data.verification.counts?.assets ?? 0} assets).`);
      } else {
        setError(data.verification?.detail || 'Catalogue verification reported degraded state.');
      }
      await fetchOverview();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Catalogue verification failed.');
    } finally {
      setActionBusy(false);
    }
  };

  const handleMigrateCatalogue = async () => {
    setActionBusy(true);
    setError(null);
    setActionMessage(null);
    try {
      const resp = await fetch('/api/hydra/catalogue/migrate', {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ activateRouting: true }),
      });
      const data = await resp.json().catch(() => ({}));
      if (!resp.ok || !data.ok) {
        throw new Error(data.error || `Catalogue migration failed (HTTP ${resp.status}).`);
      }
      setActionMessage(`Migrated ${data.migration?.catalogueCounts?.folders ?? 0} folder(s) and ${data.migration?.catalogueCounts?.assets ?? 0} asset(s) (parity ${data.migration?.parityVerified ? 'verified' : 'warning'}).`);
      await fetchOverview();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Catalogue migration failed.');
    } finally {
      setActionBusy(false);
    }
  };

  const handleRecoverCatalogue = async (mode: 'replay_to_catalogue' | 'fallback_control_plane') => {
    setActionBusy(true);
    setError(null);
    setActionMessage(null);
    try {
      const resp = await fetch('/api/hydra/catalogue/recover', {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ mode, authorized: catalogueBootstrapAuthorized }),
      });
      const data = await resp.json().catch(() => ({}));
      if (!resp.ok || !data.ok) {
        throw new Error(data.error || `Catalogue recovery failed (HTTP ${resp.status}).`);
      }
      setActionMessage(data.recovery?.detail || 'Catalogue recovery completed.');
      await fetchOverview();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Catalogue recovery failed.');
    } finally {
      setActionBusy(false);
    }
  };

  const handleDisableCatalogue = async () => {
    setActionBusy(true);
    setError(null);
    setActionMessage(null);
    try {
      const resp = await fetch('/api/hydra/catalogue/disable', {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ reason: 'Disabled by operator in Hydrive Visualizer' }),
      });
      const data = await resp.json().catch(() => ({}));
      if (!resp.ok || !data.ok) {
        throw new Error(data.error || `Disable catalogue failed (HTTP ${resp.status}).`);
      }
      setActionMessage('Catalogue binding disabled (reference preserved for recovery or re-binding).');
      await fetchOverview();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Disable catalogue failed.');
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

  const runLaneAction = useCallback(async (label: string, path: string, body: Record<string, unknown> = {}) => {
    setActionBusy(true);
    setActionMessage(null);
    setError(null);
    try {
      const resp = await fetch(path, {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      const data = await resp.json().catch(() => ({}));
      if (!resp.ok) {
        throw new Error(data.error || `${label} failed (HTTP ${resp.status}).`);
      }
      setActionMessage(`${label} completed.`);
      await fetchOverview();
    } catch (err) {
      setError(err instanceof Error ? err.message : `${label} failed.`);
    } finally {
      setActionBusy(false);
    }
  }, [fetchOverview]);

  const renderShardConfigOverlay = (role: HydraLayoutRole) => {
    if (!overview) return null;
    const roleShards = overview.shards[role] || [];
    const roleFamilies = new Set(
      role === 'mirror'
        ? overview.independence.primaryProviderFamilies
        : overview.independence.mirrorProviderFamilies
    );
    const roleOppositeWorkers = new Set(
      role === 'mirror'
        ? overview.independence.primaryWorkerIds
        : overview.independence.mirrorWorkerIds
    );
    return (
      <div data-testid="hydra-shard-modal" className="flex flex-col gap-4">
        <p className="text-[11px] font-mono text-white/60">
          Vault account references only — raw credentials are never persisted or exposed.
        </p>

        <div className="flex flex-col gap-2">
          <div className="text-[10px] font-mono uppercase tracking-wider text-white/55">
            Configured Shards ({roleShards.length})
          </div>
          {roleShards.length === 0 ? (
            <p className="text-xs font-mono text-white/50">
              No shards configured for {role} yet. Add one below.
            </p>
          ) : (
            roleShards.map((shard) => (
              <div
                key={shard.shardId}
                className="p-2.5 border-b border-white/[0.08] flex items-center justify-between gap-3 text-xs font-mono"
              >
                <div className="min-w-0">
                  <div className="font-semibold text-white/90 truncate">
                    [{shard.category.toUpperCase()}] {shard.provider} · {shard.targetNamespace}
                  </div>
                  <div className="text-[11px] text-white/55">
                    {shard.category === 'physical'
                      ? `Worker: ${shard.workerId}`
                      : `Account: ${shard.accountAlias || shard.credentialRef}`}{' '}
                    · {shard.healthStatus} · {formatBytes(shard.quotaAvailableBytes)} ({shard.capacityStatus})
                  </div>
                </div>
                <button
                  type="button"
                  disabled={actionBusy}
                  onClick={() => void handleDeleteShard(shard.shardId)}
                  className="p-1.5 text-rose-300 hover:bg-rose-500/15 rounded-xs cursor-pointer shrink-0"
                  title="Remove shard"
                >
                  <Trash2 className="w-4 h-4" />
                </button>
              </div>
            ))
          )}
        </div>

        <form onSubmit={handleAddShard} className="border-t border-white/[0.1] pt-3 flex flex-col gap-2.5">
          <div className="text-[10px] font-mono uppercase tracking-wider text-white/55 flex items-center gap-1.5">
            <Plus className="w-3.5 h-3.5" /> Add Account / Shard to {role}
          </div>
          <div className="grid grid-cols-1 gap-2.5">
            <label className="flex flex-col gap-1 text-[11px] font-mono">
              <span className="text-white/55">Category</span>
              <select
                value={formCategory}
                onChange={(e) => setFormCategory(e.target.value as HydraCategory)}
                className="px-2.5 py-1.5 bg-white/[0.05] border border-white/[0.14] text-white rounded-xs"
              >
                <option value="git">Git (Repos, code, docs)</option>
                <option value="bucket">Bucket (Large media &amp; binaries)</option>
                <option value="physical">Physical (ATAX Remote worker)</option>
              </select>
            </label>
            <label className="flex flex-col gap-1 text-[11px] font-mono">
              <span className="text-white/55">Provider</span>
              <select
                value={formProvider}
                onChange={(e) => setFormProvider(e.target.value)}
                className="px-2.5 py-1.5 bg-white/[0.05] border border-white/[0.14] text-white rounded-xs"
              >
                {providersForCategory.map((p) => {
                  const blocked = p.category !== 'physical' && roleFamilies.has(p.family);
                  return (
                    <option key={p.provider} value={p.provider} disabled={blocked}>
                      {p.label} {blocked ? '(Used by opposite layout — blocked)' : ''}
                    </option>
                  );
                })}
              </select>
            </label>
            {formCategory === 'physical' ? (
              <label className="flex flex-col gap-1 text-[11px] font-mono">
                <span className="text-white/55">ATAX Remote Worker ID</span>
                <input
                  type="text"
                  required
                  list="hydra-remote-workers"
                  value={formWorkerId}
                  onChange={(e) => setFormWorkerId(e.target.value)}
                  placeholder="e.g. linux-todadjp-hunter"
                  className="px-2.5 py-1.5 bg-white/[0.05] border border-white/[0.14] text-white rounded-xs"
                />
                <datalist id="hydra-remote-workers">
                  {overview.remoteWorkers
                    .filter((w) => !roleOppositeWorkers.has(w.workerId.toLowerCase()))
                    .map((w) => (
                      <option key={w.workerId} value={w.workerId}>
                        {w.displayName} ({w.platform}{w.online ? ', online' : ', offline'})
                      </option>
                    ))}
                </datalist>
              </label>
            ) : (
              <label className="flex flex-col gap-1 text-[11px] font-mono">
                <span className="text-white/55">Vault Account Alias</span>
                <input
                  type="text"
                  required
                  list="hydra-connected-accounts"
                  value={formAccountAlias}
                  onChange={(e) => setFormAccountAlias(e.target.value)}
                  placeholder="e.g. DINILMUSICK or TODADJP"
                  className="px-2.5 py-1.5 bg-white/[0.05] border border-white/[0.14] text-white rounded-xs"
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
            <label className="flex flex-col gap-1 text-[11px] font-mono">
              <span className="text-white/55">
                {formCategory === 'git' ? 'Repository (owner/repo)' : formCategory === 'bucket' ? 'Bucket Name' : 'Rooted Directory Path'}
              </span>
              <input
                type="text"
                required
                value={formTargetNamespace}
                onChange={(e) => setFormTargetNamespace(e.target.value)}
                placeholder={formCategory === 'git' ? 'owner/hydrive-git-shard' : formCategory === 'bucket' ? 'hydrive-bucket-01' : '/srv/hydrive/shard-a'}
                className="px-2.5 py-1.5 bg-white/[0.05] border border-white/[0.14] text-white rounded-xs"
              />
            </label>
            <div className="grid grid-cols-2 gap-2">
              <label className="flex flex-col gap-1 text-[11px] font-mono">
                <span className="text-white/55">Base Path (optional)</span>
                <input
                  type="text"
                  value={formBasePath}
                  onChange={(e) => setFormBasePath(e.target.value)}
                  placeholder="hydrive"
                  className="px-2.5 py-1.5 bg-white/[0.05] border border-white/[0.14] text-white rounded-xs"
                />
              </label>
              <label className="flex flex-col gap-1 text-[11px] font-mono">
                <span className="text-white/55">Verified Quota (GB)</span>
                <input
                  type="number"
                  min="0"
                  step="any"
                  value={formQuotaGb}
                  onChange={(e) => setFormQuotaGb(e.target.value)}
                  placeholder="Optional"
                  className="px-2.5 py-1.5 bg-white/[0.05] border border-white/[0.14] text-white rounded-xs"
                />
              </label>
            </div>
          </div>
          <div className="flex justify-end pt-1">
            <button
              type="submit"
              disabled={actionBusy}
              onClick={() => setEditingRole(role)}
              className="px-3 py-1.5 text-xs font-mono uppercase tracking-wider bg-[var(--atax-theme-accent)] text-[#140D0B] font-semibold rounded-xs cursor-pointer disabled:opacity-50"
            >
              Save Shard
            </button>
          </div>
        </form>
      </div>
    );
  };

  const floatingNotices = (
    <div className="flex flex-col gap-2 w-full">
      {loading && !overview && (
        <BaseTransparentWidget
          variant="notice"
          data-testid="hydra-view-loading"
          className="px-3 py-2 text-[11px] font-mono text-white/75"
        >
          Loading Hydra / Hydrive telemetry...
        </BaseTransparentWidget>
      )}
      {overview && (
        <BaseTransparentWidget variant="notice" className="px-3 py-2 flex flex-wrap items-center gap-2 text-[10px] font-mono">
          <span
            data-testid="hydra-status-badge"
            className={`uppercase font-semibold ${
              overview.drive.status === 'healthy'
                ? 'text-emerald-300'
                : overview.drive.status === 'blocked'
                  ? 'text-rose-300'
                  : 'text-amber-300'
            }`}
          >
            {overview.drive.name} · {overview.drive.status}
          </span>
          <span className="text-white/35">·</span>
          <span
            data-testid="hydra-independence-badge"
            className={`inline-flex items-center gap-1 ${
              overview.independence.independent ? 'text-emerald-300' : 'text-rose-300'
            }`}
          >
            {overview.independence.independent ? <ShieldCheck className="w-3 h-3" /> : <ShieldAlert className="w-3 h-3" />}
            {overview.independence.independent ? 'Independent' : 'Overlap Alert'}
          </span>
          <span className="text-white/35">·</span>
          <span data-testid="hydra-auto-backup-badge" className="text-violet-300">
            Linked ({overview.shardLinks?.length ?? 0})
          </span>
          {overview.mandatoryPolicy && (
            <>
              <span className="text-white/35">·</span>
              <span
                data-testid="hydra-mandatory-mirror-badge"
                className={overview.mandatoryPolicy.compliant ? 'text-emerald-300' : 'text-amber-300'}
              >
                {overview.mandatoryPolicy.compliant ? 'Mirror Compliant' : 'Mirror Missing'}
              </span>
            </>
          )}
          <span className="text-white/35">·</span>
          <span
            data-testid="hydra-catalogue-status-badge"
            className={
              (overview.catalogueStatus?.state || 'awaiting_account') === 'connected'
                ? 'text-emerald-300'
                : (overview.catalogueStatus?.state || 'awaiting_account') === 'degraded'
                  ? 'text-rose-300'
                  : 'text-amber-300'
            }
          >
            Catalogue: {(overview.catalogueStatus?.state || 'awaiting_account').replace(/_/g, ' ')}
          </span>
          <span className="text-white/35">·</span>
          <span className="text-white/55">Sync: {formatTimestamp(overview.drive.lastSyncAt)}</span>
        </BaseTransparentWidget>
      )}
      {error && (
        <BaseTransparentWidget variant="notice" role="alert" className="px-3 py-2 text-[11px] font-mono text-rose-200 flex items-center gap-2">
          <AlertTriangle className="w-3.5 h-3.5 shrink-0 text-rose-300" />
          <span>{error}</span>
        </BaseTransparentWidget>
      )}
      {actionMessage && (
        <BaseTransparentWidget variant="notice" className="px-3 py-2 text-[11px] font-mono text-emerald-200 flex items-center gap-2">
          <CheckCircle2 className="w-3.5 h-3.5 shrink-0 text-emerald-300" />
          <span>{actionMessage}</span>
        </BaseTransparentWidget>
      )}
      {overview?.capacityParity && overview.capacityParity.alerts.length > 0 && (
        <BaseTransparentWidget
          variant="notice"
          data-testid="hydra-capacity-parity-alerts"
          className="px-3 py-2 text-[11px] font-mono text-amber-200"
        >
          <div className="flex items-center gap-1.5 font-semibold">
            <AlertTriangle className="w-3.5 h-3.5 text-amber-300 shrink-0" />
            <span>
              Parity Alert · Primary {overview.capacityParity.totalPrimaryGb} GB / Mirror {overview.capacityParity.totalMirrorGb} GB
              {overview.capacityParity.totalDeficitGb > 0 ? ` · Deficit ${overview.capacityParity.totalDeficitGb} GB` : ''}
            </span>
          </div>
        </BaseTransparentWidget>
      )}
      {overview && overview.warnings.length > 0 && (
        <BaseTransparentWidget
          variant="notice"
          data-testid="hydra-warnings-panel"
          className="px-3 py-2 text-[11px] font-mono text-amber-100/90"
        >
          {overview.warnings.length} health/parity warning{overview.warnings.length === 1 ? '' : 's'} — double-click a node to inspect
        </BaseTransparentWidget>
      )}
    </div>
  );

  const folderExplorerGroups: ConstellationMenuGroup[] = overview ? (() => {
    const folders = [...(overview.folders || [])].sort((a, b) => a.logicalPath.localeCompare(b.logicalPath));
    const folderByPath = new Map(folders.map((folder) => [folder.logicalPath.replace(/\/$/, ''), folder]));
    const shardById = new Map(allShardsFlat.map((shard) => [shard.shardId, shard]));
    const items: ConstellationMenuItem[] = folders.map((folder) => {
      const folderPath = folder.logicalPath.replace(/\/$/, '');
      const parentPath = folderPath.includes('/') ? folderPath.slice(0, folderPath.lastIndexOf('/')) : '';
      const parent = folderByPath.get(parentPath);
      const assets = overview.assets.filter((asset) =>
        asset.folderPath === folder.logicalPath ||
        asset.folderPath === folderPath ||
        asset.logicalPath.startsWith(`${folderPath}/`)
      );
      const totalBytes = assets.reduce((sum, asset) => sum + (Number.isFinite(asset.sizeBytes) ? asset.sizeBytes : 0), 0);
      const categoryCounts = assets.reduce<Record<string, number>>((counts, asset) => {
        counts[asset.classificationCategory] = (counts[asset.classificationCategory] || 0) + 1;
        return counts;
      }, {});
      return {
        id: `hydra-folder-${folder.folderId}`,
        title: folderPath.split('/').pop() || folderPath,
        shortLabel: shortConstellationLabel(folderPath.split('/').pop() || folderPath, 14),
        subtitle: `${assets.length} item(s) · ${formatBytes(totalBytes)}`,
        description: folderPath,
        meta: Object.entries(categoryCounts).map(([category, count]) => `${category}: ${count}`).join(' · ') || 'Empty folder',
        icon: <Folder className="w-5 h-5" aria-hidden="true" />,
        parentId: parent ? `hydra-folder-${parent.folderId}` : undefined,
        ariaLabel: `Hydra folder ${folderPath}`,
        overlayWidthClass: 'w-[min(620px,calc(100vw-32px))]',
        overlaySubtitle: `${assets.length} assets · ${formatBytes(totalBytes)} · ${folder.sensitivity}`,
        overlayContent: (
          <div className="flex flex-col gap-3 text-xs font-mono">
            <div className="grid grid-cols-2 gap-2 border-b border-white/[0.1] pb-3">
              <div><div className="text-[10px] uppercase text-white/45">Folder ID</div><div className="break-all text-white/85">{folder.folderId}</div></div>
              <div><div className="text-[10px] uppercase text-white/45">Default category</div><div className="text-white/85">{folder.defaultCategory || 'Automatic'}</div></div>
              <div className="col-span-2"><div className="text-[10px] uppercase text-white/45">Logical path</div><div className="break-all text-white/90">{folderPath}</div></div>
              <div><div className="text-[10px] uppercase text-white/45">Sensitivity</div><div className="text-white/85">{folder.sensitivity}</div></div>
              <div><div className="text-[10px] uppercase text-white/45">Updated</div><div className="text-white/85">{formatTimestamp(folder.updatedAt)}</div></div>
            </div>
            <div className="flex flex-col gap-1.5">
              <div className="text-[10px] uppercase tracking-wider text-white/55">Contents ({assets.length})</div>
              {assets.length === 0 ? <p className="text-white/45">This folder has no indexed assets yet.</p> : assets.map((asset) => {
                const primary = asset.primaryShardId ? shardById.get(asset.primaryShardId) : undefined;
                const mirror = asset.mirrorShardId ? shardById.get(asset.mirrorShardId) : undefined;
                return (
                  <div key={asset.assetId} className="border-b border-white/[0.08] py-2">
                    <div className="flex items-center justify-between gap-2">
                      <span className="min-w-0 truncate text-white/90">{asset.filename || asset.logicalPath.split('/').pop()}</span>
                      <span className="shrink-0 text-white/50">{formatBytes(asset.sizeBytes)}</span>
                    </div>
                    <div className="mt-1 flex flex-wrap gap-x-3 gap-y-1 text-[10px] text-white/50">
                      <span>{asset.mimeType || asset.classificationCategory}</span>
                      <span>Primary: {primary ? `${primary.provider} · ${primary.targetNamespace}` : 'Unassigned'}</span>
                      <span>Mirror: {mirror ? `${mirror.provider} · ${mirror.targetNamespace}` : 'None verified'}</span>
                      <span className={asset.protectionStatus === 'protected' ? 'text-emerald-300' : 'text-amber-300'}>{asset.protectionStatus}</span>
                    </div>
                  </div>
                );
              })}
            </div>
            <div className="border-t border-white/[0.1] pt-2">
              <div className="mb-1 text-[10px] uppercase tracking-wider text-white/55">Backend namespace references</div>
              <pre className="max-h-36 overflow-auto whitespace-pre-wrap break-all text-[10px] text-white/55">{JSON.stringify(folder.backendNamespaceMap || {}, null, 2)}</pre>
            </div>
          </div>
        ),
      };
    });
    items.unshift({
      id: 'hydra-create-folder',
      title: 'New Folder',
      shortLabel: 'New Folder',
      subtitle: 'Create a logical Hydra folder',
      description: 'Create a folder namespace. Hydra will resolve its physical storage placement independently.',
      icon: <Plus className="w-5 h-5" aria-hidden="true" />,
      overlayWidthClass: 'w-[min(420px,calc(100vw-32px))]',
      overlayContent: (
        <form onSubmit={handleCreateFolder} className="flex flex-col gap-3 text-xs font-mono">
          <label className="flex flex-col gap-1.5">
            <span className="text-white/65">Folder path</span>
            <input
              autoFocus
              value={newFolderPath}
              onChange={(event) => setNewFolderPath(event.target.value)}
              placeholder="Projects/ATAX/Source"
              maxLength={512}
              required
              className="w-full rounded-xs border border-white/15 bg-white/[0.06] px-3 py-2 text-white outline-none focus:border-[var(--atax-theme-accent)]"
            />
          </label>
          <p className="text-[10px] text-white/45">Use a path to create nested folders. No provider or shard is selected here.</p>
          <button type="submit" disabled={actionBusy || !newFolderPath.trim()} className="self-start rounded-xs bg-[var(--atax-theme-accent)] px-3 py-2 text-[10px] font-semibold uppercase tracking-wider text-[#140D0B] disabled:opacity-50">
            {actionBusy ? 'Creating…' : 'Create Folder'}
          </button>
        </form>
      ),
    });
    return [{
      id: 'hydra-folder-explorer',
      label: 'My Folders',
      subtitle: `${folders.length} folder(s) · database-backed catalogue`,
      motif: 'cluster',
      tone: 'primary',
      items,
    }];
  })() : [];

  const hydraGroups: ConstellationMenuGroup[] = overview ? (() => {
    const layoutItems: ConstellationMenuItem[] = (['primary', 'mirror'] as const).map((role) => {
      const layoutMeta = overview.layouts[role];
      const summary = overview.capacity[role];
      const isPrimary = role === 'primary';
      const families = isPrimary
        ? overview.independence.primaryProviderFamilies
        : overview.independence.mirrorProviderFamilies;

      return {
        id: `hydra-layout-${role}`,
        title: layoutMeta.label,
        shortLabel: isPrimary ? 'Primary' : 'Mirror',
        subtitle: isPrimary ? 'Primary Storage Layout' : 'Independent Mirror Layout',
        description: `${formatBytes(summary.verifiedAvailableBytes)} available · Parity ${formatBytes(overview.capacity.usableAvailableBytes)} (${overview.capacity.parityStatus}).`,
        statusLabel: `${summary.healthyWritableShards}/${summary.totalShards} healthy`,
        meta: families.length > 0 ? families.join(', ') : 'No providers',
        icon: isPrimary ? <HardDrive className="w-5 h-5" aria-hidden="true" /> : <ShieldCheck className="w-5 h-5" aria-hidden="true" />,
        ariaLabel: `${layoutMeta.label} storage layout`,
        dataAttributes: { 'data-testid': `hydra-tile-${role}` },
        overlaySubtitle: `${summary.healthyWritableShards}/${summary.totalShards} healthy · ${overview.capacity.parityStatus}`,
        overlayContent: renderShardConfigOverlay(role),
        onDoubleClick: () => setEditingRole(role),
      };
    });

    if (overview.capacityParity?.thirdMirror) {
      layoutItems.push({
        id: 'hydra-layout-physical-mirror',
        title: '3rd Physical Mirror',
        shortLabel: '3rd Mirror',
        subtitle: 'Physical ATAX Remote Workers',
        description: `${overview.capacityParity.thirdMirror.shardCount} worker shard(s) configured for offline/local resilience.`,
        statusLabel: overview.capacityParity.thirdMirror.configured ? 'configured' : 'unconfigured',
        meta: `${overview.remoteWorkers.filter((w) => w.online).length}/${overview.remoteWorkers.length} workers online`,
        icon: <Server className="w-5 h-5" aria-hidden="true" />,
        dataAttributes: { 'data-testid': 'hydra-third-mirror-badge' },
        overlayContent: (
          <div className="flex flex-col gap-2 text-xs font-mono">
            {overview.remoteWorkers.length === 0 ? (
              <p className="text-white/55">No paired ATAX Remote workers detected.</p>
            ) : (
              overview.remoteWorkers.map((w) => (
                <div key={w.workerId} className="border-b border-white/[0.08] pb-2 flex items-center justify-between gap-2">
                  <div>
                    <div className="text-white/90 font-semibold">{w.displayName}</div>
                    <div className="text-[11px] text-white/55">{w.workerId} · {w.platform}</div>
                  </div>
                  <span className={w.online ? 'text-emerald-300' : 'text-white/45'}>{w.online ? 'online' : 'offline'}</span>
                </div>
              ))
            )}
          </div>
        ),
      });
    }

    const catalogueBinding = overview.catalogueBinding ?? null;
    const catalogueStatus = overview.catalogueStatus?.state || catalogueBinding?.connectionStatus || 'awaiting_account';
    const routingActive = Boolean(overview.catalogueStatus?.routingActive ?? catalogueBinding?.metadata?.catalogueRoutingActive);
    const lastCatalogueError = typeof catalogueBinding?.metadata?.lastError === 'string'
      ? catalogueBinding.metadata.lastError
      : null;
    layoutItems.push({
      id: 'hydra-catalogue-database',
      title: 'Catalogue Database',
      shortLabel: 'Catalogue DB',
      subtitle: catalogueBinding
        ? `${catalogueBinding.provider === 'neon' ? 'Neon' : 'Supabase'} · ${catalogueBinding.accountAlias}`
        : 'Per-Hydrive external catalogue (unbound)',
      description: catalogueBinding
        ? `Ref: ${catalogueBinding.externalDatabaseRef || 'Awaiting database ref'} · Routing ${routingActive ? 'external' : 'control-plane'}`
        : 'Select a Supabase or Neon Vault account to bind this Hydrive to its own independent catalogue database.',
      statusLabel: catalogueStatus.replace(/_/g, ' '),
      meta: catalogueBinding?.lastVerifiedAt
        ? `Verified ${formatTimestamp(catalogueBinding.lastVerifiedAt)}`
        : 'Not bootstrapped',
      icon: <Database className="w-5 h-5" aria-hidden="true" />,
      ariaLabel: 'Hydrive catalogue database infrastructure binding',
      dataAttributes: { 'data-testid': 'hydra-tile-catalogue-db' },
      overlayWidthClass: 'w-[min(560px,calc(100vw-32px))]',
      overlaySubtitle: `Status: ${catalogueStatus.replace(/_/g, ' ')} · Infrastructure metadata (not a content folder)`,
      overlayContent: (
        <div data-testid="hydra-catalogue-panel" className="flex flex-col gap-3 text-xs font-mono">
          <div className="grid grid-cols-2 gap-2 border-b border-white/[0.1] pb-3 text-[11px]">
            <div>
              <div className="text-[10px] uppercase text-white/45">Status</div>
              <div className={catalogueStatus === 'connected' ? 'text-emerald-300 font-semibold' : catalogueStatus === 'degraded' ? 'text-rose-300 font-semibold' : 'text-amber-300 font-semibold'}>
                {catalogueStatus.replace(/_/g, ' ')}
              </div>
            </div>
            <div>
              <div className="text-[10px] uppercase text-white/45">Provider / Account</div>
              <div className="text-white/90">{catalogueBinding ? `${catalogueBinding.provider} · ${catalogueBinding.accountAlias}` : 'None bound'}</div>
            </div>
            <div>
              <div className="text-[10px] uppercase text-white/45">External Database Ref</div>
              <div className="text-white/85 break-all">{catalogueBinding?.externalDatabaseRef || 'Awaiting database ref'}</div>
            </div>
            <div>
              <div className="text-[10px] uppercase text-white/45">Metadata Routing</div>
              <div className="text-white/85">{routingActive ? 'External catalogue active' : 'Control-plane fallback'}</div>
            </div>
            <div>
              <div className="text-[10px] uppercase text-white/45">Schema Version</div>
              <div className="text-white/85">{catalogueBinding?.schemaVersion ? `v${catalogueBinding.schemaVersion}` : 'Not bootstrapped'}</div>
            </div>
            <div>
              <div className="text-[10px] uppercase text-white/45">Last Verified</div>
              <div className="text-white/85">{formatTimestamp(catalogueBinding?.lastVerifiedAt)}</div>
            </div>
            {lastCatalogueError && (
              <div className="col-span-2 text-rose-300 text-[11px] bg-rose-500/10 border border-rose-500/25 px-2 py-1.5 rounded-xs">
                {lastCatalogueError}
              </div>
            )}
          </div>

          <form onSubmit={handleBindCatalogue} className="flex flex-col gap-2 border-b border-white/[0.1] pb-3">
            <div className="text-[10px] uppercase tracking-wider text-white/60">1. Bind Vault Database Account</div>
            <div className="grid grid-cols-2 gap-2">
              <label className="flex flex-col gap-1 text-[11px]">
                <span className="text-white/55">Provider</span>
                <select
                  aria-label="Catalogue Provider"
                  value={catalogueProvider}
                  onChange={(e) => {
                    const next = e.target.value as 'supabase_db' | 'neon';
                    setCatalogueProvider(next);
                  }}
                  className="px-2 py-1.5 bg-white/[0.06] border border-white/[0.14] text-white rounded-xs"
                >
                  <option value="supabase_db">Supabase Postgres</option>
                  <option value="neon">Neon Postgres</option>
                </select>
              </label>
              <label className="flex flex-col gap-1 text-[11px]">
                <span className="text-white/55">Vault Account Alias</span>
                <input
                  type="text"
                  list="hydra-catalogue-account-list"
                  required
                  value={catalogueAccountAlias}
                  onChange={(e) => setCatalogueAccountAlias(e.target.value)}
                  placeholder="Select or enter alias"
                  className="px-2 py-1.5 bg-white/[0.06] border border-white/[0.14] text-white rounded-xs"
                />
                <datalist id="hydra-catalogue-account-list">
                  {catalogueAccountOptions
                    .filter((a) => a.provider === catalogueProvider)
                    .map((a) => (
                      <option key={`${a.provider}-${a.accountAlias}`} value={a.accountAlias}>
                        {a.label}
                      </option>
                    ))}
                </datalist>
              </label>
            </div>
            <label className="flex flex-col gap-1 text-[11px]">
              <span className="text-white/55">
                {catalogueProvider === 'neon'
                  ? 'External Database Ref (Neon projectId or projectId/branchId/dbName)'
                  : 'External Database Ref (Supabase projectRef)'}
              </span>
              <input
                type="text"
                value={catalogueDatabaseRef}
                onChange={(e) => setCatalogueDatabaseRef(e.target.value)}
                placeholder={catalogueProvider === 'neon' ? 'ep-hydrive-01/br-main/neondb' : 'abcdefghijklmnopqrst'}
                className="px-2 py-1.5 bg-white/[0.06] border border-white/[0.14] text-white rounded-xs"
              />
            </label>
            <div className="flex items-center justify-between gap-2 pt-1">
              <span className="text-[10px] text-white/45">No credentials are stored; Vault resolves tokens at runtime.</span>
              <button
                type="submit"
                disabled={actionBusy || !catalogueAccountAlias.trim()}
                className="px-3 py-1.5 text-[10px] uppercase tracking-wider bg-[var(--atax-theme-accent)] text-[#140D0B] font-semibold rounded-xs cursor-pointer disabled:opacity-50"
              >
                Bind Account
              </button>
            </div>
          </form>

          <div className="flex flex-col gap-2 border-b border-white/[0.1] pb-3">
            <div className="text-[10px] uppercase tracking-wider text-white/60">2. Explicit Bootstrap & Verification</div>
            <label className="flex items-start gap-2 text-[11px] text-white/75 cursor-pointer">
              <input
                type="checkbox"
                checked={catalogueBootstrapAuthorized}
                onChange={(e) => setCatalogueBootstrapAuthorized(e.target.checked)}
                className="mt-0.5"
              />
              <span>I explicitly authorize bootstrapping and verifying the per-Hydrive catalogue schema in the bound external database.</span>
            </label>
            <div className="flex flex-wrap gap-1.5 pt-1">
              <button
                type="button"
                disabled={actionBusy || !catalogueBinding || !catalogueBootstrapAuthorized}
                onClick={() => void handleBootstrapCatalogue()}
                className="px-2.5 py-1.5 text-[10px] uppercase tracking-wider border border-emerald-400/50 text-emerald-200 bg-emerald-500/15 rounded-xs cursor-pointer disabled:opacity-40"
              >
                Bootstrap & Verify
              </button>
              <button
                type="button"
                disabled={actionBusy || !catalogueBinding?.externalDatabaseRef}
                onClick={() => void handleVerifyCatalogue()}
                className="px-2.5 py-1.5 text-[10px] uppercase tracking-wider border border-white/25 text-white/85 rounded-xs cursor-pointer disabled:opacity-40"
              >
                Verify Connection
              </button>
              <button
                type="button"
                disabled={actionBusy || catalogueStatus !== 'connected'}
                onClick={() => void handleMigrateCatalogue()}
                className="px-2.5 py-1.5 text-[10px] uppercase tracking-wider border border-sky-400/50 text-sky-200 bg-sky-500/15 rounded-xs cursor-pointer disabled:opacity-40"
              >
                Migrate Metadata
              </button>
            </div>
          </div>

          <div className="flex flex-col gap-2">
            <div className="text-[10px] uppercase tracking-wider text-white/60">3. Recovery & Isolation Controls</div>
            <div className="flex flex-wrap gap-1.5">
              <button
                type="button"
                disabled={actionBusy || !catalogueBinding}
                onClick={() => void handleRecoverCatalogue('replay_to_catalogue')}
                className="px-2.5 py-1.5 text-[10px] uppercase tracking-wider border border-amber-400/40 text-amber-200 bg-amber-500/10 rounded-xs cursor-pointer disabled:opacity-40"
              >
                Replay from Control Plane
              </button>
              <button
                type="button"
                disabled={actionBusy || !catalogueBinding}
                onClick={() => void handleRecoverCatalogue('fallback_control_plane')}
                className="px-2.5 py-1.5 text-[10px] uppercase tracking-wider border border-white/20 text-white/75 rounded-xs cursor-pointer disabled:opacity-40"
              >
                Fallback to Control Plane
              </button>
              <button
                type="button"
                disabled={actionBusy || !catalogueBinding || catalogueStatus === 'disabled'}
                onClick={() => void handleDisableCatalogue()}
                className="px-2.5 py-1.5 text-[10px] uppercase tracking-wider border border-rose-400/40 text-rose-200 bg-rose-500/10 rounded-xs cursor-pointer disabled:opacity-40"
              >
                Disable Binding
              </button>
            </div>
          </div>
        </div>
      ),
    });

    const laneItems: ConstellationMenuItem[] = (overview.laneTiles || []).map((lane) => ({
      id: `hydra-lane-${lane.laneId}`,
      title: lane.label,
      shortLabel: shortConstellationLabel(lane.label, 14),
      subtitle: `${lane.laneRole} lane · ${lane.protectionStatus}`,
      description: `${lane.healthyShardCount}/${lane.shardCount} healthy shards · ${formatBytes(lane.capacityAvailableBytes)} free.`,
      statusLabel: lane.healthStatus,
      meta: `${lane.failureDomains.length} failure domain${lane.failureDomains.length === 1 ? '' : 's'}`,
      icon: lane.laneRole === 'primary' ? <HardDrive className="w-5 h-5" aria-hidden="true" /> : <ShieldCheck className="w-5 h-5" aria-hidden="true" />,
      overlaySubtitle: `${lane.laneRole.toUpperCase()} · ${lane.healthStatus} · ${lane.protectionStatus}`,
      overlayContent: (
        <div className="flex flex-col gap-4 text-xs font-mono">
          <div className="grid grid-cols-2 gap-2 text-[11px]">
            <div><span className="text-white/50">Verified Assets:</span> {lane.verifiedAssetsCount}</div>
            <div><span className="text-white/50">Pending Sync:</span> {lane.pendingReplicationCount}</div>
            <div><span className="text-white/50">Failed Ops:</span> {lane.failedOperationsCount}</div>
            <div><span className="text-white/50">Available:</span> {formatBytes(lane.capacityAvailableBytes)}</div>
            <div className="col-span-2"><span className="text-white/50">Last Verified:</span> {formatTimestamp(lane.lastVerifiedAt)}</div>
            <div className="col-span-2"><span className="text-white/50">Failure Domains:</span> {lane.failureDomains.join(', ') || 'None'}</div>
          </div>

          <div className="flex flex-wrap gap-1.5">
            <button type="button" disabled={actionBusy} onClick={() => void runLaneAction('Preview Onboarding', '/api/hydra/onboarding/preview')} className="px-2.5 py-1 text-[10px] uppercase border border-white/20 text-white/85 rounded-xs hover:border-white/40 cursor-pointer disabled:opacity-50">
              Preview Onboarding
            </button>
            <button type="button" disabled={actionBusy} onClick={() => void runLaneAction('Reconcile Accounts', '/api/hydra/onboarding/reconcile')} className="px-2.5 py-1 text-[10px] uppercase border border-sky-400/40 text-sky-200 bg-sky-500/10 rounded-xs hover:bg-sky-500/20 cursor-pointer disabled:opacity-50">
              Reconcile
            </button>
            <button type="button" disabled={actionBusy} onClick={() => void runLaneAction('Rebalance', '/api/hydra/rebalance')} className="px-2.5 py-1 text-[10px] uppercase border border-white/20 text-white/85 rounded-xs hover:border-white/40 cursor-pointer disabled:opacity-50">
              Rebalance
            </button>
            <button type="button" disabled={actionBusy} onClick={() => void runLaneAction('Verify Backups', '/api/hydra/verify')} className="px-2.5 py-1 text-[10px] uppercase border border-emerald-400/40 text-emerald-200 bg-emerald-500/10 rounded-xs hover:bg-emerald-500/20 cursor-pointer disabled:opacity-50">
              Verify Backups
            </button>
          </div>

          <div className="flex flex-col gap-1.5 border-t border-white/[0.1] pt-3">
            <div className="text-[10px] uppercase tracking-wider text-white/55">Lane Shards ({lane.shards.length})</div>
            {lane.shards.length === 0 ? (
              <p className="text-white/45 text-[11px]">No shards assigned to this lane.</p>
            ) : (
              lane.shards.map((sh) => (
                <div key={sh.shardId} className="border-b border-white/[0.06] pb-1.5 flex items-center justify-between gap-2 text-[11px]">
                  <span className="truncate text-white/85">[{sh.category}] {sh.provider} · {sh.targetNamespace}</span>
                  <span className="text-white/50 shrink-0">{sh.healthStatus}</span>
                </div>
              ))
            )}
          </div>
        </div>
      ),
    }));

    const accountItems: ConstellationMenuItem[] = vaultAccounts.map((acct) => {
      const defaultHydra = acct.hydraProviders[0];
      const primaryCategory = acct.categories[0];
      const CategoryIcon =
        primaryCategory === 'git' ? GitBranch : primaryCategory === 'database' ? Database : primaryCategory === 'physical' ? Server : HardDrive;
      const assignAccount = (role: HydraLayoutRole) => {
        if (defaultHydra) {
          setFormCategory(defaultHydra.category);
          setFormProvider(defaultHydra.provider);
        }
        setFormAccountAlias(acct.accountAlias);
        setEditingRole(role);
      };
      return {
        id: acct.accountId || `${acct.vaultProvider}-${acct.accountAlias}`,
        title: acct.label,
        shortLabel: shortConstellationLabel(acct.label, 14),
        subtitle: `${acct.vaultProvider} · ${acct.categories.join(' / ')}`,
        description: `Vault alias: ${acct.accountAlias}. Assign directly as a Primary or Mirror shard.`,
        statusLabel: acct.status,
        meta: acct.categories.join(' · '),
        icon: <CategoryIcon className="w-5 h-5" aria-hidden="true" />,
        ariaLabel: `Hydra storage account ${acct.label}`,
        overlayContent: (
          <div className="flex flex-col gap-3 text-xs font-mono">
            <div className="text-white/75">
              Alias: <span className="text-white">{acct.accountAlias}</span> · Provider: <span className="text-white">{acct.vaultProvider}</span>
            </div>
            <div className="flex gap-2">
              <button type="button" onClick={() => assignAccount('primary')} className="flex-1 rounded-xs border border-amber-400/40 bg-amber-500/15 px-3 py-1.5 text-[11px] uppercase text-amber-100 hover:bg-amber-500/25 cursor-pointer">
                + Add as Primary
              </button>
              <button type="button" onClick={() => assignAccount('mirror')} className="flex-1 rounded-xs border border-sky-400/40 bg-sky-500/15 px-3 py-1.5 text-[11px] uppercase text-sky-100 hover:bg-sky-500/25 cursor-pointer">
                + Add as Mirror
              </button>
            </div>
            {editingRole && renderShardConfigOverlay(editingRole)}
          </div>
        ),
      };
    });

    const categoryItems: ConstellationMenuItem[] = (['git', 'bucket', 'database', 'physical'] as const).map((cat) => {
      const p = overview.capacity.categoryParity[cat];
      const MetaIcon = CATEGORY_META[cat].icon;
      return {
        id: `hydra-cat-${cat}`,
        title: CATEGORY_META[cat].label,
        shortLabel: CATEGORY_META[cat].label,
        subtitle: p.status.replace(/_/g, ' '),
        description: CATEGORY_META[cat].hint,
        statusLabel: p.status.replace(/_/g, ' '),
        meta: `P: ${formatBytes(p.primaryAvailableBytes)} · M: ${formatBytes(p.mirrorAvailableBytes)}`,
        icon: <MetaIcon className="w-5 h-5" aria-hidden="true" />,
        overlayContent: (
          <div className="flex flex-col gap-3 text-xs font-mono">
            <p className="text-white/70">{CATEGORY_META[cat].hint}</p>
            <div className="grid grid-cols-2 gap-3 border-t border-white/[0.1] pt-3">
              <div><div className="text-[10px] text-white/50 uppercase">Primary Free</div><div className="text-white/95 font-semibold">{formatBytes(p.primaryAvailableBytes)}</div></div>
              <div><div className="text-[10px] text-white/50 uppercase">Mirror Free</div><div className="text-white/95 font-semibold">{formatBytes(p.mirrorAvailableBytes)}</div></div>
              <div className="col-span-2"><div className="text-[10px] text-white/50 uppercase">Status</div><div className="text-sky-200 uppercase">{p.status.replace(/_/g, ' ')}</div></div>
            </div>
          </div>
        ),
      };
    });

    const syncItems: ConstellationMenuItem[] = [
      {
        id: 'hydra-sync-scheduler',
        title: 'Sync Scheduler',
        shortLabel: 'Scheduler',
        subtitle: `Mode: ${overview.drive.syncScheduleMode.replace(/_/g, ' ')}`,
        description: `Last sync: ${formatTimestamp(overview.drive.lastSyncAt)} · Next: ${formatTimestamp(overview.drive.nextSyncAt)}`,
        statusLabel: overview.drive.status,
        meta: `${overview.recentSyncRuns.length} recent runs`,
        icon: <RefreshCw className="w-5 h-5" aria-hidden="true" />,
        overlayContent: (
          <div className="flex flex-col gap-3 text-xs font-mono">
            <div className="flex flex-wrap items-center gap-2">
              <select
                aria-label="Sync Schedule"
                value={overview.drive.syncScheduleMode}
                disabled={actionBusy}
                onChange={(e) => void handleScheduleChange(e.target.value as HydraSyncScheduleMode)}
                className="flex-1 px-2.5 py-1.5 text-xs bg-white/[0.06] border border-white/[0.14] text-white rounded-xs"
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
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs uppercase tracking-wider bg-[var(--atax-theme-accent)] text-[#140D0B] font-semibold rounded-xs cursor-pointer disabled:opacity-50"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${actionBusy ? 'animate-spin' : ''}`} />
                Sync Now
              </button>
            </div>
            <div className="text-[11px] text-white/60 space-y-1 border-t border-white/[0.08] pt-2">
              <div>Last sync: {formatTimestamp(overview.drive.lastSyncAt)}</div>
              <div>Last verified: {formatTimestamp(overview.drive.lastVerifiedAt)}</div>
              <div>Next due: {formatTimestamp(overview.drive.nextSyncAt)}</div>
            </div>
          </div>
        ),
      },
      ...overview.recentSyncRuns.slice(0, 8).map((run) => ({
        id: `hydra-run-${run.runId}`,
        title: `${run.triggerType} sync`,
        shortLabel: shortConstellationLabel(`${run.triggerType} · ${run.status}`, 14),
        subtitle: run.status,
        description: `Scanned ${run.assetsScanned} · Verified ${run.assetsVerified} · Synced ${run.assetsSynced} · Failed ${run.assetsFailed}`,
        statusLabel: run.status,
        meta: formatTimestamp(run.startedAt),
        icon: <Clock className="w-5 h-5" aria-hidden="true" />,
      })),
    ];

    const assetSearchOverlay = (
      <div data-testid="hydra-asset-search-panel" className="flex flex-col gap-3 text-xs font-mono">
        <div className="flex flex-wrap gap-1.5 text-[10px]">
          {(['all', 'document', 'repo', 'script', 'media'] as const).map((tag) => (
            <button
              key={tag}
              type="button"
              onClick={() => setAssetTagFilter(tag)}
              className={`px-2 py-0.5 rounded-xs border uppercase cursor-pointer ${
                assetTagFilter === tag
                  ? 'border-[var(--atax-theme-accent)] text-[var(--atax-theme-accent)]'
                  : 'border-white/15 text-white/55'
              }`}
            >
              {tag === 'all' ? 'All' : tag === 'repo' ? 'Repos' : `${tag}s`}
            </button>
          ))}
        </div>
        <div className="relative">
          <Search className="w-3.5 h-3.5 text-white/40 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
          <input
            type="text"
            data-testid="hydra-asset-search-input"
            value={assetSearchQuery}
            onChange={(e) => setAssetSearchQuery(e.target.value)}
            placeholder="Fuzzy search Hydrive assets..."
            className="w-full pl-8 pr-3 py-1.5 text-xs bg-white/[0.05] border border-white/[0.14] text-white rounded-xs focus:outline-none"
          />
        </div>
        <div className="flex flex-col gap-1.5 max-h-60 overflow-y-auto">
          {assetSearchHits.length === 0 ? (
            <p className="text-white/45 text-[11px]">No matching protected assets.</p>
          ) : (
            assetSearchHits.map((hit) => (
              <div key={hit.assetId} data-testid="hydra-asset-search-hit" className="border-b border-white/[0.08] pb-2 flex items-center justify-between gap-2">
                <div className="min-w-0">
                  <div className="text-white/90 truncate">{hit.logicalPath}</div>
                  {assetSearchQuery.trim() && (
                    <div className="text-[10px] text-emerald-300">{Math.round(hit.score * 100)}% match</div>
                  )}
                </div>
                <button
                  type="button"
                  onClick={() => void handleOpenAssetViewer(hit.assetId)}
                  className="px-2 py-0.5 text-[10px] uppercase border border-white/25 text-white/85 rounded-xs cursor-pointer shrink-0 inline-flex items-center gap-1"
                >
                  <Eye className="w-3 h-3" /> View
                </button>
              </div>
            ))
          )}
        </div>
        {(viewerLoading || viewerError || viewerAsset) && (
          <div data-testid="hydra-asset-viewer-modal" className="border-t border-white/[0.12] pt-3 flex flex-col gap-2">
            {viewerLoading && <p className="text-white/60">Loading verified asset...</p>}
            {viewerError && <p className="text-rose-300">{viewerError}</p>}
            {viewerAsset && (
              <>
                <div className="flex items-center justify-between gap-2">
                  <span className="font-semibold text-white truncate">{viewerAsset.asset.logicalPath}</span>
                  <button type="button" onClick={() => { setViewerAsset(null); setViewerError(null); }} className="text-white/50 hover:text-white cursor-pointer">
                    <X className="w-3.5 h-3.5" />
                  </button>
                </div>
                <div className="flex flex-wrap gap-2 text-[10px]">
                  {(viewerAsset.primaryUrl || viewerAsset.links?.primary?.url) && (
                    <a href={viewerAsset.primaryUrl || viewerAsset.links?.primary?.url || '#'} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 text-sky-300 hover:underline">
                      <ExternalLink className="w-3 h-3" /> Primary
                    </a>
                  )}
                  {(viewerAsset.mirrorUrl || viewerAsset.links?.mirror?.url) && (
                    <a href={viewerAsset.mirrorUrl || viewerAsset.links?.mirror?.url || '#'} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 text-emerald-300 hover:underline">
                      <ExternalLink className="w-3 h-3" /> Mirror
                    </a>
                  )}
                </div>
                {viewerAsset.contentText !== null ? (
                  <pre className="p-2 bg-black/30 text-[11px] overflow-x-auto max-h-48 whitespace-pre-wrap">{viewerAsset.contentText}</pre>
                ) : (
                  <p className="text-[11px] text-white/55">Binary asset verified (SHA-256: {viewerAsset.asset.sha256Checksum?.slice(0, 16)}…)</p>
                )}
              </>
            )}
          </div>
        )}
      </div>
    );

    const assetItems: ConstellationMenuItem[] = [
      {
        id: 'hydra-asset-search',
        title: 'Search Assets',
        shortLabel: 'Search',
        subtitle: `${overview.assets.length} tracked asset(s)`,
        description: 'Fuzzy & similarity search across Hydrive documents, repos, scripts, and media.',
        icon: <Search className="w-5 h-5" aria-hidden="true" />,
        overlayWidthClass: 'w-[min(520px,calc(100vw-48px))]',
        overlayContent: assetSearchOverlay,
      },
      ...overview.assets.slice(0, 18).map((asset: any) => ({
        id: `hydra-asset-${asset.assetId}`,
        title: asset.logicalPath,
        shortLabel: shortConstellationLabel(asset.logicalPath.split('/').pop() || asset.logicalPath, 14),
        subtitle: asset.mimeType || 'asset',
        description: `Verified checksum ${asset.sha256Checksum?.slice(0, 12) || 'n/a'}…`,
        icon: <FileText className="w-5 h-5" aria-hidden="true" />,
        overlayWidthClass: 'w-[min(520px,calc(100vw-48px))]',
        overlayContent: assetSearchOverlay,
        onDoubleClick: () => void handleOpenAssetViewer(asset.assetId),
      })),
    ];

    const tombstoneItems: ConstellationMenuItem[] = overview.tombstones
      .filter((t) => t.mirrorDeleteStatus === 'retained')
      .map((t) => ({
        id: `hydra-tombstone-${t.tombstoneId}`,
        title: t.logicalPath,
        shortLabel: shortConstellationLabel(t.logicalPath.split('/').pop() || t.logicalPath, 14),
        subtitle: 'Retained Tombstone',
        description: `Retained on mirror until ${formatTimestamp(t.retainUntil)}.`,
        statusLabel: t.mirrorDeleteStatus,
        icon: <RotateCcw className="w-5 h-5" aria-hidden="true" />,
        overlayContent: (
          <div className="flex flex-col gap-3 text-xs font-mono">
            <div className="text-white/70">Path: <span className="text-white">{t.logicalPath}</span></div>
            <div className="text-white/60">Retained until: {formatTimestamp(t.retainUntil)}</div>
            <button
              type="button"
              disabled={actionBusy}
              onClick={() => void handleRestoreAsset(t.assetId)}
              className="self-start px-3 py-1.5 text-xs uppercase border border-[var(--atax-theme-accent)] text-[var(--atax-theme-accent)] rounded-xs cursor-pointer disabled:opacity-50"
            >
              Restore Asset
            </button>
          </div>
        ),
      }));

    return [
      { id: 'hydra-layouts', label: 'Storage Layouts', subtitle: 'Primary, Independent Mirror & 3rd Physical Mirror', motif: 'orbit', tone: 'primary', items: layoutItems },
      ...(laneItems.length > 0 ? [{ id: 'hydra-lanes', label: 'Protection Lanes', subtitle: 'Multi-lane diversity & onboarding', motif: 'cluster' as const, tone: 'secondary' as const, items: laneItems }] : []),
      { id: 'hydra-vault-accounts', label: 'Storage & DB Accounts', subtitle: 'Consolidated Vault accounts for Hydrive shards', motif: 'cluster', tone: 'secondary', items: accountItems },
      { id: 'hydra-categories', label: 'Category Parity', subtitle: 'Git, Bucket, Database & Physical balance', motif: 'orbit', tone: 'accent', items: categoryItems },
      { id: 'hydra-sync', label: 'Sync & Scheduler', subtitle: 'Schedule controls & recent runs', motif: 'flow', tone: 'primary', items: syncItems },
      { id: 'hydra-assets', label: 'Protected Assets', subtitle: 'Fuzzy search & verified preview', motif: 'cluster', tone: 'secondary', items: assetItems },
      { id: 'hydra-tombstones', label: 'Tombstones', subtitle: 'Recoverable retained deletions', motif: 'orbit', tone: 'accent', items: tombstoneItems },
    ];
  })() : [];

  const renderCapacityBar = (role: 'primary' | 'mirror') => {
    if (!overview) return null;
    const shards = overview.shards[role] || [];
    const categories = (['git', 'bucket', 'database', 'physical'] as const).map((category) => {
      const matching = shards.filter((shard) => shard.category === category && shard.capacityStatus === 'verified');
      const total = matching.reduce((sum, shard) => sum + (typeof shard.quotaTotalBytes === 'number' ? shard.quotaTotalBytes : 0), 0);
      const used = matching.reduce((sum, shard) => {
        if (typeof shard.quotaUsedBytes === 'number') return sum + shard.quotaUsedBytes;
        if (typeof shard.quotaTotalBytes === 'number' && typeof shard.quotaAvailableBytes === 'number') {
          return sum + Math.max(0, shard.quotaTotalBytes - shard.quotaAvailableBytes);
        }
        return sum;
      }, 0);
      return { category, total, used };
    }).filter((entry) => entry.total > 0);
    const totalBytes = categories.reduce((sum, entry) => sum + entry.total, 0);
    const usedBytes = categories.reduce((sum, entry) => sum + entry.used, 0);
    return (
      <div className="min-w-[150px] max-w-[210px] flex flex-col gap-1" data-testid={`hydra-capacity-bar-${role}`}>
        <div className="flex items-center justify-between gap-2 text-[9px] uppercase tracking-wider text-white/55">
          <span>{role === 'primary' ? 'Primary' : 'Mirror'}</span>
          <span>{totalBytes > 0 ? `${formatBytes(usedBytes)} / ${formatBytes(totalBytes)}` : 'Unverified'}</span>
        </div>
        <div className="flex h-2 w-full overflow-hidden rounded-full bg-white/10" aria-label={`${role} verified used capacity`}>
          {categories.map((entry) => (
            <div
              key={entry.category}
              className={entry.category === 'git' ? 'bg-sky-400' : entry.category === 'bucket' ? 'bg-violet-400' : entry.category === 'database' ? 'bg-amber-300' : 'bg-emerald-400'}
              style={{ width: totalBytes > 0 ? `${(entry.used / totalBytes) * 100}%` : '0%' }}
              title={`${entry.category}: ${formatBytes(entry.used)} used of ${formatBytes(entry.total)}`}
            />
          ))}
        </div>
      </div>
    );
  };

  return (
    <div data-testid="hydra-view" className="relative h-full w-full">
      <ConstellationTileGrid
        fullScreen
        overlayTopOffsetPx={overlayTopOffsetPx}
        groups={viewMode === 'explorer' ? folderExplorerGroups : hydraGroups}
        ariaLabel="Hydra Constellation Menu"
        canvasTitle={viewMode === 'explorer' ? 'Hydra Folder Explorer' : 'Hydrive Visualizer'}
        canvasSubtitle={viewMode === 'explorer' ? 'Your folders · Double-click to inspect contents and storage locations' : 'Primary and mirror composition · Double-click for shard details'}
        canvasTestId="hydra-constellation-canvas"
        floatingNotices={floatingNotices}
        headerActions={
          <div className="flex items-center gap-3">
            {viewMode === 'visualizer' && overview && (
              <div className="hidden xl:flex items-center gap-3 border-r border-white/10 pr-3">
                {renderCapacityBar('primary')}
                {renderCapacityBar('mirror')}
              </div>
            )}
            <div className="inline-flex items-center rounded-xs border border-white/15 p-0.5">
              <button type="button" aria-pressed={viewMode === 'explorer'} onClick={() => setViewMode('explorer')} className={`px-2 py-1 text-[10px] uppercase tracking-wider rounded-xs cursor-pointer ${viewMode === 'explorer' ? 'bg-white/15 text-white' : 'text-white/55'}`}>Folder Explorer</button>
              <button type="button" aria-pressed={viewMode === 'visualizer'} onClick={() => setViewMode('visualizer')} className={`px-2 py-1 text-[10px] uppercase tracking-wider rounded-xs cursor-pointer ${viewMode === 'visualizer' ? 'bg-white/15 text-white' : 'text-white/55'}`}>Hydrive Visualizer</button>
            </div>
            {viewMode === 'visualizer' && (
              <button type="button" disabled={actionBusy} onClick={() => void handleSyncNow()} className="inline-flex items-center gap-1.5 text-[11px] font-sans uppercase tracking-[0.08em] text-white/70 hover:text-white cursor-pointer disabled:opacity-50">
                <RefreshCw className={`w-3.5 h-3.5 ${actionBusy ? 'animate-spin' : ''}`} /> Sync Now
              </button>
            )}
          </div>
        }
        onSelectItem={(item) => {
          if (!item) setEditingRole(null);
        }}
        emptyText={loading && !overview ? 'Loading Hydra telemetry…' : 'No items configured on this page yet.'}
      />
    </div>
  );
}
