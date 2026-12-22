import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Box,
  Cpu,
  ExternalLink,
  Flame,
  GitBranch,
  Plus,
  RefreshCw,
  Server,
  Terminal,
  Trash2,
  Wrench,
  X,
} from 'lucide-react';
import {
  FERNA_FMRL_POLICY,
  FERNA_PROVIDER_CATALOG,
  FERNA_SHARD_CATEGORIES,
  FERNA_STACK_PROFILES,
  type FernaFmrlPolicy,
  type FernaFurnaceRecord,
  type FernaShardCategory,
} from '../../../../shared/elements/ferna/contract.mjs';
import {
  ConstellationTileGrid,
  type ConstellationMenuGroup,
} from '../../ConstellationTileGrid';
import { shortConstellationLabel } from '../../../utils/constellationLayout';

interface FernaAccountCandidate {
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

interface FernaOverviewPayload {
  element: 'ferna';
  unitName: 'Furnace';
  fmrlPolicy?: FernaFmrlPolicy;
  furnaces: FernaFurnaceRecord[];
  accounts: FernaAccountCandidate[];
  summary: {
    furnaceCount: number;
    totalShards: number;
    activeShards: number;
    connectedAccounts: number;
    healthyShards: number;
    byCategory: Record<FernaShardCategory, number>;
    usagePercent: number | null;
    usageState: 'measured' | 'unavailable';
    availableAccountCount: number;
  };
  fetchedAt: string;
}

interface FernaActivityEntry {
  id: string;
  timestamp: string;
  source: 'furnace' | 'repo' | 'shard' | 'worker';
  level: 'info' | 'success' | 'warn' | 'error';
  action: string;
  message: string;
}

interface FernaActivityPayload {
  furnaceId: string;
  furnaceName: string;
  furnaceSlug: string;
  status: string;
  loadedRepo: {
    url: string | null;
    branch: string;
  };
  shardCount: number;
  events: FernaActivityEntry[];
  fetchedAt: string;
}

interface FernaCliEntry {
  id: string;
  command: string;
  output: string;
  ok: boolean;
  exitCode: number;
  dispatched?: boolean;
  latencyMs: number;
}

interface FernaViewProps {
  refreshTick?: number;
  onLoadingChange?: (loading: boolean) => void;
}

const CATEGORY_LABELS: Record<FernaShardCategory, string> = {
  ci: 'CI / Build',
  container: 'Container',
  worker: 'Worker',
};

export function FernaView({ refreshTick = 0, onLoadingChange }: FernaViewProps) {
  const [overview, setOverview] = useState<FernaOverviewPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [selectedFurnaceId, setSelectedFurnaceId] = useState<string | null>(null);
  const [showCreateModal, setShowCreateModal] = useState(false);

  // Create Furnace form
  const [newName, setNewName] = useState('');
  const [newDescription, setNewDescription] = useState('');
  const [newStack, setNewStack] = useState('node_ts');
  const [newRepoUrl, setNewRepoUrl] = useState('');

  // Repo swap form on selected furnace
  const [repoInput, setRepoInput] = useState('');
  const [branchInput, setBranchInput] = useState('main');

  // Manual shard add form
  const [shardCategory, setShardCategory] = useState<FernaShardCategory>('ci');
  const [shardProvider, setShardProvider] = useState('github_actions');
  const [shardLabel, setShardLabel] = useState('');
  const [shardWorkerId, setShardWorkerId] = useState('');

  // Furnace Live Activity & CLI Terminal state
  const [activity, setActivity] = useState<FernaActivityPayload | null>(null);
  const [activityLoading, setActivityLoading] = useState(false);
  const [activityError, setActivityError] = useState<string | null>(null);
  const [livePolling, setLivePolling] = useState(false);
  const [cliLogsByFurnace, setCliLogsByFurnace] = useState<Record<string, FernaCliEntry[]>>({});
  const [cliInput, setCliInput] = useState('');
  const [cliRunning, setCliRunning] = useState(false);
  const [cliHistory, setCliHistory] = useState<string[]>([]);
  const [cliHistoryIndex, setCliHistoryIndex] = useState(-1);

  const loadOverview = useCallback(async () => {
    setLoading(true);
    onLoadingChange?.(true);
    setError(null);
    try {
      const res = await fetch('/api/ferna/overview', { credentials: 'include', cache: 'no-store' });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || `Ferna overview failed (${res.status})`);
      setOverview(data as FernaOverviewPayload);
      setSelectedFurnaceId((prev) => {
        if (prev && (data.furnaces || []).some((f: FernaFurnaceRecord) => f.id === prev)) return prev;
        return data.furnaces?.[0]?.id || null;
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load Ferna Furnaces.');
    } finally {
      setLoading(false);
      onLoadingChange?.(false);
    }
  }, [onLoadingChange]);

  useEffect(() => {
    void loadOverview();
  }, [loadOverview, refreshTick]);

  const selectedFurnace = useMemo(
    () => overview?.furnaces.find((f) => f.id === selectedFurnaceId) || null,
    [overview, selectedFurnaceId]
  );

  const loadActivity = useCallback(async (furnaceId: string) => {
    setActivityLoading(true);
    setActivityError(null);
    try {
      const res = await fetch(`/api/ferna/furnaces/${encodeURIComponent(furnaceId)}/activity`, {
        credentials: 'include',
        cache: 'no-store',
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || `Failed to load Furnace activity (${res.status})`);
      setActivity(data as FernaActivityPayload);
    } catch (err) {
      setActivityError(err instanceof Error ? err.message : 'Unable to load Furnace activity.');
    } finally {
      setActivityLoading(false);
    }
  }, []);

  useEffect(() => {
    if (selectedFurnace) {
      setRepoInput(selectedFurnace.attachedRepoUrl || '');
      setBranchInput(selectedFurnace.attachedRepoBranch || 'main');
      void loadActivity(selectedFurnace.id);
    } else {
      setActivity(null);
    }
  }, [selectedFurnace, loadActivity]);

  useEffect(() => {
    if (!livePolling || !selectedFurnace) return;
    const timer = window.setInterval(() => {
      void loadActivity(selectedFurnace.id);
    }, 10000);
    return () => window.clearInterval(timer);
  }, [livePolling, selectedFurnace, loadActivity]);

  const categoryProviders = useMemo(
    () => Object.values(FERNA_PROVIDER_CATALOG).filter((p) => p.category === shardCategory),
    [shardCategory]
  );

  useEffect(() => {
    if (categoryProviders.length && !categoryProviders.some((p) => p.id === shardProvider)) {
      setShardProvider(categoryProviders[0].id);
    }
  }, [categoryProviders, shardProvider]);

  const handleCreateFurnace = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newName.trim()) return;
    setError(null);
    try {
      const res = await fetch('/api/ferna/furnaces', {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: newName.trim(),
          description: newDescription.trim(),
          stackProfile: newStack,
          attachedRepoUrl: newRepoUrl.trim() || null,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to create Furnace');
      setNewName('');
      setNewDescription('');
      setNewRepoUrl('');
      setShowCreateModal(false);
      await loadOverview();
      if (data.furnace?.id) setSelectedFurnaceId(data.furnace.id);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to create Furnace');
    }
  };

  const handleSwapRepo = async () => {
    if (!selectedFurnace) return;
    setError(null);
    try {
      const res = await fetch(`/api/ferna/furnaces/${encodeURIComponent(selectedFurnace.id)}`, {
        method: 'PATCH',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          attachedRepoUrl: repoInput.trim() || null,
          attachedRepoBranch: branchInput.trim() || 'main',
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to update attached repo');
      await loadOverview();
      await loadActivity(selectedFurnace.id);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to update attached repo');
    }
  };

  const handleDeleteFurnace = async (id: string) => {
    setError(null);
    try {
      const res = await fetch(`/api/ferna/furnaces/${encodeURIComponent(id)}`, { method: 'DELETE', credentials: 'include' });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to delete Furnace');
      await loadOverview();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to delete Furnace');
    }
  };

  const handleAttachShard = async (payload: {
    furnaceId: string;
    category: FernaShardCategory;
    provider: string;
    providerAccountId?: string | null;
    remoteWorkerId?: string | null;
    label?: string;
    quotaUsed?: number | null;
    quotaTotal?: number | null;
    quotaUnit?: string | null;
  }) => {
    setError(null);
    try {
      const res = await fetch(`/api/ferna/furnaces/${encodeURIComponent(payload.furnaceId)}/shards`, {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to attach Ferna Shard');
      setShardLabel('');
      setShardWorkerId('');
      await loadOverview();
      await loadActivity(payload.furnaceId);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to attach Ferna Shard');
    }
  };

  const handleRemoveShard = async (shardId: string) => {
    setError(null);
    try {
      const res = await fetch(`/api/ferna/shards/${encodeURIComponent(shardId)}`, { method: 'DELETE', credentials: 'include' });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to remove Ferna Shard');
      await loadOverview();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to remove Ferna Shard');
    }
  };

  const handleRunFurnaceCli = async (rawCmd?: string) => {
    if (!selectedFurnace || cliRunning) return;
    const cmd = String(rawCmd ?? cliInput).trim();
    if (!cmd) return;

    if (cmd.toLowerCase() === 'clear') {
      setCliLogsByFurnace((prev) => ({ ...prev, [selectedFurnace.id]: [] }));
      setCliInput('');
      return;
    }

    setCliRunning(true);
    setCliInput('');
    setCliHistory((prev) => [cmd, ...prev.filter((c) => c !== cmd)].slice(0, 40));
    setCliHistoryIndex(-1);

    try {
      const res = await fetch(`/api/ferna/furnaces/${encodeURIComponent(selectedFurnace.id)}/exec`, {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ command: cmd }),
      });
      const data = await res.json();
      const entry: FernaCliEntry = {
        id: `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        command: cmd,
        output: res.ok
          ? String(data.output || '(no output)')
          : String(data.error || `Command failed (HTTP ${res.status})`),
        ok: Boolean(res.ok && data.ok),
        exitCode: typeof data.exitCode === 'number' ? data.exitCode : res.ok ? 0 : 1,
        dispatched: Boolean(data.dispatched),
        latencyMs: typeof data.latencyMs === 'number' ? data.latencyMs : 0,
      };
      setCliLogsByFurnace((prev) => ({
        ...prev,
        [selectedFurnace.id]: [...(prev[selectedFurnace.id] || []), entry].slice(-30),
      }));
      await Promise.all([loadOverview(), loadActivity(selectedFurnace.id)]);
    } catch (err) {
      const entry: FernaCliEntry = {
        id: `${Date.now()}-err`,
        command: cmd,
        output: err instanceof Error ? err.message : 'Unable to execute Furnace command.',
        ok: false,
        exitCode: 1,
        latencyMs: 0,
      };
      setCliLogsByFurnace((prev) => ({
        ...prev,
        [selectedFurnace.id]: [...(prev[selectedFurnace.id] || []), entry].slice(-30),
      }));
    } finally {
      setCliRunning(false);
    }
  };

  const handleCliKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'ArrowUp') {
      if (cliHistory.length === 0) return;
      e.preventDefault();
      const next = Math.min(cliHistoryIndex + 1, cliHistory.length - 1);
      setCliHistoryIndex(next);
      setCliInput(cliHistory[next] || '');
    } else if (e.key === 'ArrowDown') {
      if (cliHistoryIndex <= 0) {
        setCliHistoryIndex(-1);
        setCliInput('');
        return;
      }
      e.preventDefault();
      const next = cliHistoryIndex - 1;
      setCliHistoryIndex(next);
      setCliInput(cliHistory[next] || '');
    }
  };

  const summary = overview?.summary;

  return (
    <div className="flex flex-col gap-5" data-testid="ferna-view">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--atax-theme-node-border)] pb-4">
        <div className="flex items-center gap-3">
          <div className="w-9 h-9 rounded-sm border border-amber-500/40 bg-amber-500/10 flex items-center justify-center text-amber-400">
            <Flame className="w-5 h-5" />
          </div>
          <div>
            <h1 className="font-display text-lg font-bold tracking-wider uppercase text-[var(--atax-theme-node-text)]">
              Ferna · Furnaces
            </h1>
            <p className="text-xs text-[var(--atax-theme-text-muted)]">
              Fire element — development, build, compile &amp; code editing environments composed of CI, container, and worker shards.
            </p>
          </div>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => void loadOverview()}
            className="px-3 py-1.5 text-xs font-mono uppercase tracking-wider border border-[var(--atax-theme-node-border)] bg-[var(--atax-theme-canvas-panel)] text-[var(--atax-theme-text)] hover:border-[var(--atax-theme-accent)] rounded-xs inline-flex items-center gap-1.5 cursor-pointer"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            Refresh
          </button>
          <button
            type="button"
            onClick={() => setShowCreateModal(true)}
            data-testid="ferna-create-furnace-btn"
            className="px-3 py-1.5 text-xs font-mono uppercase tracking-wider bg-[var(--atax-theme-accent)] text-[#140D0B] font-semibold rounded-xs inline-flex items-center gap-1.5 cursor-pointer"
          >
            <Plus className="w-3.5 h-3.5" />
            New Furnace
          </button>
        </div>
      </div>

      {error && (
        <div className="border border-rose-500/40 bg-rose-500/10 text-rose-200 px-3 py-2 rounded-xs text-xs font-mono">
          {error}
        </div>
      )}

      {/* Furnace FMRL Account-Safety Policy Banner */}
      <div
        className="border border-amber-500/30 bg-amber-500/5 px-3.5 py-2.5 rounded-sm flex flex-wrap items-center justify-between gap-2 text-xs"
        data-testid="ferna-fmrl-policy-banner"
      >
        <div className="flex items-center gap-2 text-[var(--atax-theme-text)]">
          <span className="font-mono uppercase tracking-wider text-[10px] px-1.5 py-0.5 rounded-xs border border-amber-500/40 bg-amber-500/15 text-amber-300 font-semibold">
            FMRL in Furnace
          </span>
          <span>
            Public FMRL CI bridge is strictly <strong>last-resort only</strong> (external CI &amp; direct GitHub Actions across accounts run first).
          </span>
        </div>
        <span className="font-mono text-[11px] text-[var(--atax-theme-text-muted)]">
          Codespace delete cooldown: min {overview?.fmrlPolicy?.codespaceMinDeleteAgeDays ?? FERNA_FMRL_POLICY.codespaceMinDeleteAgeDays} days ({overview?.fmrlPolicy?.codespaceMinDeleteAgeHours ?? FERNA_FMRL_POLICY.codespaceMinDeleteAgeHours}h)
        </span>
      </div>

      {/* Summary KPI Row */}
      <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
        <div className="border border-[var(--atax-theme-node-border)] bg-[var(--atax-theme-canvas-panel)] p-3 rounded-sm">
          <div className="text-[10px] font-mono uppercase tracking-wider text-[var(--atax-theme-text-muted)]">Furnaces</div>
          <div className="text-xl font-display font-bold text-[var(--atax-theme-node-text)] mt-1">
            {summary?.furnaceCount ?? 0}
          </div>
        </div>
        <div className="border border-[var(--atax-theme-node-border)] bg-[var(--atax-theme-canvas-panel)] p-3 rounded-sm">
          <div className="text-[10px] font-mono uppercase tracking-wider text-[var(--atax-theme-text-muted)]">Ferna Shards</div>
          <div className="text-xl font-display font-bold text-[var(--atax-theme-node-text)] mt-1">
            {summary?.activeShards ?? 0}
            <span className="text-xs font-mono text-[var(--atax-theme-text-muted)] ml-2">
              CI {summary?.byCategory.ci ?? 0} · Container {summary?.byCategory.container ?? 0} · Worker {summary?.byCategory.worker ?? 0}
            </span>
          </div>
        </div>
        <div className="border border-[var(--atax-theme-node-border)] bg-[var(--atax-theme-canvas-panel)] p-3 rounded-sm">
          <div className="text-[10px] font-mono uppercase tracking-wider text-[var(--atax-theme-text-muted)]">Dev / Compute Accounts</div>
          <div className="text-xl font-display font-bold text-[var(--atax-theme-node-text)] mt-1">
            {summary?.availableAccountCount ?? 0}
          </div>
        </div>
        <div className="border border-[var(--atax-theme-node-border)] bg-[var(--atax-theme-canvas-panel)] p-3 rounded-sm">
          <div className="text-[10px] font-mono uppercase tracking-wider text-[var(--atax-theme-text-muted)]">Furnace Usage</div>
          <div className="text-xl font-display font-bold text-[var(--atax-theme-node-text)] mt-1">
            {summary?.usagePercent !== null && summary?.usagePercent !== undefined ? `${summary.usagePercent}%` : '—'}
          </div>
        </div>
      </div>

      {/* Unified Ferna Constellation Menu: Furnaces + Dev & Compute Accounts */}
      <ConstellationTileGrid
        groups={
          [
            {
              id: 'ferna-furnaces',
              label: `Furnaces (${overview?.furnaces.length ?? 0})`,
              subtitle: 'Swappable build & runtime environments',
              motif: 'cluster',
              tone: 'primary',
              onAdd: () => setShowCreateModal(true),
              addLabel: 'New Furnace',
              items: (overview?.furnaces || []).map((furnace) => {
                const active = furnace.id === selectedFurnaceId;
                return {
                  id: furnace.id,
                  title: furnace.name,
                  shortLabel: shortConstellationLabel(furnace.name, 14),
                  subtitle: furnace.language || furnace.stackProfile,
                  description:
                    furnace.attachedRepoUrl
                      ? `${furnace.attachedRepoUrl} (${furnace.attachedRepoBranch || 'main'})`
                      : furnace.framework || 'Any repo (swappable)',
                  statusLabel:
                    furnace.usage.usagePercent !== null
                      ? `${furnace.usage.usagePercent}% used`
                      : furnace.status,
                  meta: `${furnace.usage.activeShards} shards · ${furnace.usage.connectedAccounts} accounts`,
                  selected: active,
                  icon: <Flame className="w-5 h-5" aria-hidden="true" />,
                  ariaLabel: `Ferna Furnace ${furnace.name}`,
                  dataAttributes: {
                    'data-testid': `ferna-furnace-tile-${furnace.slug}`,
                  },
                  onClick: () => setSelectedFurnaceId(furnace.id),
                  onDoubleClick: () => setSelectedFurnaceId(furnace.id),
                };
              }),
            },
            {
              id: 'ferna-accounts',
              label: `Dev & Compute Accounts (${overview?.accounts.length ?? 0})`,
              subtitle: 'Vault CI/Container accounts & paired ATAX Remote workers',
              motif: 'orbit',
              tone: 'secondary',
              items: (overview?.accounts || []).map((acc) => ({
                id: `ferna-acc-${acc.id}`,
                title: acc.alias,
                shortLabel: shortConstellationLabel(acc.alias, 14),
                subtitle: `${acc.providerLabel} · ${CATEGORY_LABELS[acc.category]}`,
                description: acc.supportsDualUse
                  ? 'Dual-use dev & compute account.'
                  : `${acc.providerLabel} ${CATEGORY_LABELS[acc.category]} compute target.`,
                meta: acc.source === 'remote_worker' ? 'ATAX Remote' : 'Vault account',
                icon:
                  acc.category === 'worker' ? (
                    <Server className="w-5 h-5" aria-hidden="true" />
                  ) : acc.category === 'container' ? (
                    <Box className="w-5 h-5" aria-hidden="true" />
                  ) : (
                    <Wrench className="w-5 h-5" aria-hidden="true" />
                  ),
                ariaLabel: `Ferna compute account ${acc.alias}`,
                detailBody: selectedFurnace ? (
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      void handleAttachShard({
                        furnaceId: selectedFurnace.id,
                        category: acc.category,
                        provider: acc.fernaProvider,
                        providerAccountId: acc.source === 'vault' ? acc.id.split(':')[0] : null,
                        remoteWorkerId: acc.remoteWorkerId || null,
                        label: `${acc.providerLabel} (${acc.alias})`,
                        quotaUsed: acc.quotaUsed ?? null,
                        quotaTotal: acc.quotaTotal ?? null,
                        quotaUnit: acc.quotaUnit ?? null,
                      });
                    }}
                    className="w-full rounded border border-amber-400/40 bg-amber-500/15 px-2 py-1 text-[10px] font-mono uppercase text-amber-100 hover:bg-amber-500/25 cursor-pointer"
                  >
                    + Attach to {selectedFurnace.name}
                  </button>
                ) : (
                  <span className="text-[10px] font-mono opacity-75">
                    Select a Furnace to attach this account.
                  </span>
                ),
              })),
            },
          ] as ConstellationMenuGroup[]
        }
        ariaLabel="Ferna Constellation Menu"
        canvasTitle="Ferna Constellation"
        canvasSubtitle="Select a Furnace to inspect its loaded repository, shards, activity, and CLI."
        canvasTestId="ferna-constellation-canvas"
        selectedItemId={selectedFurnaceId}
        hoverHint="Click to inspect"
        emptyText="No Furnaces or compute accounts detected yet. Use + to create a Furnace or connect accounts in Settings."
      />

      {/* Selected Furnace Inspector */}
      <div className="w-full">
        <div className="border border-[var(--atax-theme-node-border)] bg-[var(--atax-theme-canvas-panel)] rounded-sm p-4 flex flex-col gap-4">
          {selectedFurnace ? (
            <>
              <div className="flex items-start justify-between gap-3 border-b border-[var(--atax-theme-node-border)] pb-3">
                <div>
                  <div className="flex items-center gap-2">
                    <h2 className="font-display text-base font-bold text-[var(--atax-theme-node-text)]">
                      {selectedFurnace.name}
                    </h2>
                    <span className="text-[10px] font-mono uppercase px-1.5 py-0.5 rounded-xs bg-amber-500/15 text-amber-300 border border-amber-500/30">
                      {selectedFurnace.status}
                    </span>
                  </div>
                  <p className="text-xs text-[var(--atax-theme-text-muted)] mt-1">
                    {selectedFurnace.description || `${selectedFurnace.language} · ${selectedFurnace.framework}`}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => void handleDeleteFurnace(selectedFurnace.id)}
                  className="p-1.5 text-rose-400 hover:bg-rose-500/10 rounded-xs cursor-pointer"
                  title="Delete Furnace"
                >
                  <Trash2 className="w-4 h-4" />
                </button>
              </div>

              {/* Currently Loaded Repository Card */}
              <div
                data-testid="ferna-loaded-repo"
                className="border border-amber-500/30 bg-amber-500/5 rounded-xs p-3 flex flex-wrap items-center justify-between gap-2"
              >
                <div className="min-w-0 flex flex-col gap-0.5">
                  <div className="flex items-center gap-1.5 text-[10px] font-mono uppercase tracking-wider text-amber-300">
                    <GitBranch className="w-3.5 h-3.5 shrink-0" />
                    <span>Currently Loaded Repository</span>
                  </div>
                  {selectedFurnace.attachedRepoUrl ? (
                    <div className="flex flex-wrap items-center gap-2 mt-0.5">
                      <span className="font-mono text-xs text-[var(--atax-theme-node-text)] break-all">
                        {selectedFurnace.attachedRepoUrl}
                      </span>
                      <span className="text-[10px] font-mono px-1.5 py-0.5 rounded-xs border border-amber-400/40 bg-amber-500/15 text-amber-200">
                        {selectedFurnace.attachedRepoBranch || 'main'}
                      </span>
                    </div>
                  ) : (
                    <span className="font-mono text-xs text-[var(--atax-theme-text-muted)]">
                      No repository currently loaded — check out a repository below.
                    </span>
                  )}
                </div>
                {selectedFurnace.attachedRepoUrl && /^https?:\/\//i.test(selectedFurnace.attachedRepoUrl) && (
                  <a
                    href={selectedFurnace.attachedRepoUrl}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center gap-1 px-2 py-1 text-[10px] font-mono uppercase border border-amber-400/40 text-amber-200 hover:bg-amber-500/15 rounded-xs shrink-0"
                  >
                    Open Repo <ExternalLink className="w-3 h-3" />
                  </a>
                )}
              </div>

              {/* Swappable Repo Bar */}
              <div className="flex flex-col gap-1.5">
                <label className="text-[10px] font-mono uppercase tracking-wider text-[var(--atax-theme-text-muted)]">
                  Load / Swap Active Repository (not permanently bound)
                </label>
                <div className="flex flex-wrap gap-2">
                  <input
                    type="text"
                    value={repoInput}
                    onChange={(e) => setRepoInput(e.target.value)}
                    placeholder="https://github.com/owner/repo"
                    className="flex-1 min-w-[200px] px-2.5 py-1.5 text-xs font-mono bg-[var(--atax-theme-canvas)] border border-[var(--atax-theme-node-border)] rounded-xs text-[var(--atax-theme-text)]"
                  />
                  <input
                    type="text"
                    value={branchInput}
                    onChange={(e) => setBranchInput(e.target.value)}
                    placeholder="main"
                    className="w-28 px-2.5 py-1.5 text-xs font-mono bg-[var(--atax-theme-canvas)] border border-[var(--atax-theme-node-border)] rounded-xs text-[var(--atax-theme-text)]"
                  />
                  <button
                    type="button"
                    onClick={() => void handleSwapRepo()}
                    className="px-3 py-1.5 text-xs font-mono uppercase border border-amber-400/50 text-amber-300 hover:bg-amber-500/15 rounded-xs cursor-pointer"
                  >
                    Save Repo
                  </button>
                </div>
              </div>

              {/* Furnace Live Activity & CLI Terminal */}
              <div className="flex flex-col gap-2" data-testid="ferna-activity-terminal">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5 text-[10px] font-mono uppercase tracking-wider text-amber-300">
                    <Terminal className="w-3.5 h-3.5" />
                    <span>Furnace Activity &amp; CLI Console</span>
                    <span className="text-[var(--atax-theme-text-muted)]">
                      ({activity?.events.length ?? 0} events)
                    </span>
                  </div>
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => setLivePolling((prev) => !prev)}
                      data-testid="ferna-activity-live-toggle"
                      className={`px-2 py-0.5 text-[10px] font-mono uppercase rounded-xs border cursor-pointer ${
                        livePolling
                          ? 'border-emerald-400/60 bg-emerald-500/15 text-emerald-300'
                          : 'border-[var(--atax-theme-node-border)] text-[var(--atax-theme-text-muted)] hover:border-amber-400/50'
                      }`}
                    >
                      {livePolling ? 'Live (10s) · On' : 'Live (10s)'}
                    </button>
                    <button
                      type="button"
                      onClick={() => void loadActivity(selectedFurnace.id)}
                      data-testid="ferna-activity-refresh-btn"
                      className="px-2 py-0.5 text-[10px] font-mono uppercase border border-[var(--atax-theme-node-border)] text-[var(--atax-theme-text-muted)] hover:border-amber-400/50 rounded-xs inline-flex items-center gap-1 cursor-pointer"
                    >
                      <RefreshCw className={`w-3 h-3 ${activityLoading ? 'animate-spin' : ''}`} />
                      Refresh
                    </button>
                  </div>
                </div>
                <div className="flex flex-wrap items-center gap-1">
                  {[
                    'help',
                    'status',
                    'repo',
                    'shards',
                    'skipo check .',
                    'skipo inspect .',
                    'skipo diagnose .',
                    'skipo verify .',
                    'skipo test .',
                    'skipo clean . --plan',
                  ].map((quickCmd) => (
                    <button
                      key={quickCmd}
                      type="button"
                      disabled={cliRunning}
                      onClick={() => void handleRunFurnaceCli(quickCmd)}
                      className="px-2 py-0.5 text-[10px] font-mono border border-[var(--atax-theme-node-border)] bg-[var(--atax-theme-canvas)] text-[var(--atax-theme-text-muted)] hover:border-amber-400 hover:text-amber-200 rounded-xs cursor-pointer"
                    >
                      {quickCmd}
                    </button>
                  ))}
                </div>
                <div className="bg-[#0B0F14] border border-slate-800 rounded-xs p-3 font-mono text-[11px] text-slate-200 min-h-[170px] max-h-[280px] overflow-y-auto flex flex-col gap-1.5">
                  {activityError ? (
                    <div className="text-rose-400">{activityError}</div>
                  ) : !activity || activity.events.length === 0 ? (
                    <div className="text-slate-400">
                      [furnace@{selectedFurnace.slug}] Ready — waiting for repo checkouts, shard updates, Skipo CLI runs, or remote worker activity.
                    </div>
                  ) : (
                    activity.events.map((ev) => {
                      const timeStr = ev.timestamp ? new Date(ev.timestamp).toLocaleTimeString([], { hour12: false }) : '--:--:--';
                      const levelClass =
                        ev.level === 'error'
                          ? 'text-rose-400'
                          : ev.level === 'warn'
                            ? 'text-amber-300'
                            : ev.level === 'success'
                              ? 'text-emerald-400'
                              : 'text-sky-300';
                      return (
                        <div key={ev.id} className="flex items-start gap-2 leading-relaxed">
                          <span className="text-slate-500 shrink-0">{timeStr}</span>
                          <span className={`uppercase shrink-0 ${levelClass}`}>[{ev.source}]</span>
                          <span className="text-slate-200 break-words">{ev.message}</span>
                        </div>
                      );
                    })
                  )}
                  {(cliLogsByFurnace[selectedFurnace.id] || []).length > 0 && (
                    <div className="mt-2 pt-2 border-t border-slate-800 flex flex-col gap-2">
                      {(cliLogsByFurnace[selectedFurnace.id] || []).map((entry) => (
                        <div key={entry.id} className="flex flex-col gap-1">
                          <div className="flex items-center justify-between gap-2">
                            <span className="text-amber-300 break-all">
                              <span className="text-emerald-400">furnace@{selectedFurnace.slug}:~$</span> {entry.command}
                            </span>
                            <span className={`text-[10px] shrink-0 ${entry.ok ? 'text-emerald-400' : 'text-rose-400'}`}>
                              {entry.dispatched ? 'queued' : `exit ${entry.exitCode}`} · {entry.latencyMs}ms
                            </span>
                          </div>
                          <pre className={`whitespace-pre-wrap break-words text-[11px] leading-relaxed ${entry.ok ? 'text-slate-200' : 'text-rose-300'}`}>
                            {entry.output}
                          </pre>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    void handleRunFurnaceCli();
                  }}
                  className="flex items-center gap-2 bg-[#0B0F14] border border-slate-800 focus-within:border-amber-400 rounded-xs px-3 py-2"
                >
                  <span className="font-mono text-xs text-amber-400 shrink-0">
                    furnace@{selectedFurnace.slug}:~$
                  </span>
                  <input
                    type="text"
                    value={cliInput}
                    onChange={(e) => setCliInput(e.target.value)}
                    onKeyDown={handleCliKeyDown}
                    disabled={cliRunning}
                    placeholder="help | status | repo | skipo check . | skipo verify ."
                    data-testid="ferna-cli-input"
                    className="flex-1 bg-transparent font-mono text-xs text-slate-100 placeholder:text-slate-500 focus:outline-none"
                  />
                  <button
                    type="submit"
                    disabled={cliRunning || !cliInput.trim()}
                    data-testid="ferna-cli-run-btn"
                    className="px-2.5 py-1 text-[11px] font-mono uppercase bg-amber-400 text-[#140D0B] font-semibold rounded-xs disabled:opacity-40 cursor-pointer"
                  >
                    {cliRunning ? 'Running...' : 'Run'}
                  </button>
                </form>
              </div>

              {/* Attached Ferna Shards */}
              <div className="flex flex-col gap-2">
                <div className="text-[10px] font-mono uppercase tracking-wider text-[var(--atax-theme-text-muted)]">
                  Attached Ferna Shards ({selectedFurnace.shards.length})
                </div>
                {selectedFurnace.shards.length === 0 ? (
                  <p className="text-xs text-[var(--atax-theme-text-muted)]">
                    No shards attached yet. Add a CI, container, or worker shard below or click Attach from Consolidated Accounts.
                  </p>
                ) : (
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                    {selectedFurnace.shards.map((shard) => (
                      <div
                        key={shard.id}
                        className="border border-[var(--atax-theme-node-border)] bg-[var(--atax-theme-canvas)] p-2.5 rounded-xs flex items-center justify-between gap-2"
                      >
                        <div className="min-w-0">
                          <div className="text-xs font-medium text-[var(--atax-theme-node-text)] truncate">
                            {shard.label || shard.provider}
                          </div>
                          <div className="text-[10px] font-mono text-[var(--atax-theme-text-muted)]">
                            {CATEGORY_LABELS[shard.category]} · {shard.provider}
                            {shard.remoteWorkerId ? ` · ${shard.remoteWorkerId}` : ''}
                          </div>
                        </div>
                        <button
                          type="button"
                          onClick={() => void handleRemoveShard(shard.id)}
                          className="p-1 text-[var(--atax-theme-text-muted)] hover:text-rose-400 cursor-pointer"
                          title="Remove Shard"
                        >
                          <X className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    ))}
                  </div>
                )}

                {/* Add Shard inline form */}
                <div className="mt-2 pt-3 border-t border-[var(--atax-theme-node-border)] flex flex-wrap items-center gap-2">
                  <select
                    value={shardCategory}
                    onChange={(e) => setShardCategory(e.target.value as FernaShardCategory)}
                    className="px-2 py-1.5 text-xs font-mono bg-[var(--atax-theme-canvas)] border border-[var(--atax-theme-node-border)] rounded-xs text-[var(--atax-theme-text)]"
                  >
                    {FERNA_SHARD_CATEGORIES.map((c) => (
                      <option key={c} value={c}>{CATEGORY_LABELS[c]}</option>
                    ))}
                  </select>
                  <select
                    value={shardProvider}
                    onChange={(e) => setShardProvider(e.target.value)}
                    className="px-2 py-1.5 text-xs font-mono bg-[var(--atax-theme-canvas)] border border-[var(--atax-theme-node-border)] rounded-xs text-[var(--atax-theme-text)]"
                  >
                    {categoryProviders.map((p) => (
                      <option key={p.id} value={p.id}>{p.label}</option>
                    ))}
                  </select>
                  <input
                    type="text"
                    value={shardLabel}
                    onChange={(e) => setShardLabel(e.target.value)}
                    placeholder="Label (optional)"
                    className="flex-1 min-w-[120px] px-2 py-1.5 text-xs font-mono bg-[var(--atax-theme-canvas)] border border-[var(--atax-theme-node-border)] rounded-xs text-[var(--atax-theme-text)]"
                  />
                  {shardProvider === 'atax_remote' && (
                    <input
                      type="text"
                      value={shardWorkerId}
                      onChange={(e) => setShardWorkerId(e.target.value)}
                      placeholder="Remote Worker ID"
                      className="w-40 px-2 py-1.5 text-xs font-mono bg-[var(--atax-theme-canvas)] border border-[var(--atax-theme-node-border)] rounded-xs text-[var(--atax-theme-text)]"
                    />
                  )}
                  <button
                    type="button"
                    onClick={() =>
                      void handleAttachShard({
                        furnaceId: selectedFurnace.id,
                        category: shardCategory,
                        provider: shardProvider,
                        label: shardLabel.trim() || undefined,
                        remoteWorkerId: shardProvider === 'atax_remote' ? shardWorkerId.trim() : null,
                      })
                    }
                    className="px-3 py-1.5 text-xs font-mono uppercase bg-[var(--atax-theme-accent)] text-[#140D0B] font-semibold rounded-xs cursor-pointer"
                  >
                    + Add Shard
                  </button>
                </div>
              </div>
            </>
          ) : (
            <div className="text-xs text-[var(--atax-theme-text-muted)] py-8 text-center">
              Select a Furnace tile or create a new Furnace to manage its shards and repository.
            </div>
          )}
        </div>
      </div>

      {/* Create Furnace Modal */}
      {showCreateModal && (
        <div className="fixed inset-0 z-50 bg-black/70 flex items-center justify-center p-4">
          <form
            onSubmit={handleCreateFurnace}
            className="w-full max-w-md border border-[var(--atax-theme-node-border)] bg-[var(--atax-theme-canvas-panel)] rounded-sm p-5 flex flex-col gap-3"
          >
            <div className="flex items-center justify-between">
              <h3 className="font-display text-sm font-bold uppercase tracking-wider text-[var(--atax-theme-node-text)]">
                New Ferna Furnace
              </h3>
              <button type="button" onClick={() => setShowCreateModal(false)} className="text-[var(--atax-theme-text-muted)] cursor-pointer">
                <X className="w-4 h-4" />
              </button>
            </div>
            <input
              type="text"
              required
              value={newName}
              onChange={(e) => setNewName(e.target.value)}
              placeholder="Furnace name (e.g. TypeScript Web Furnace)"
              className="px-3 py-2 text-xs font-mono bg-[var(--atax-theme-canvas)] border border-[var(--atax-theme-node-border)] rounded-xs text-[var(--atax-theme-text)]"
            />
            <select
              value={newStack}
              onChange={(e) => setNewStack(e.target.value)}
              className="px-3 py-2 text-xs font-mono bg-[var(--atax-theme-canvas)] border border-[var(--atax-theme-node-border)] rounded-xs text-[var(--atax-theme-text)]"
            >
              {FERNA_STACK_PROFILES.map((profile) => (
                <option key={profile.id} value={profile.id}>
                  {profile.label} ({profile.language} · {profile.framework})
                </option>
              ))}
            </select>
            <input
              type="text"
              value={newRepoUrl}
              onChange={(e) => setNewRepoUrl(e.target.value)}
              placeholder="Optional initial repo URL (swappable anytime)"
              className="px-3 py-2 text-xs font-mono bg-[var(--atax-theme-canvas)] border border-[var(--atax-theme-node-border)] rounded-xs text-[var(--atax-theme-text)]"
            />
            <textarea
              rows={2}
              value={newDescription}
              onChange={(e) => setNewDescription(e.target.value)}
              placeholder="Environment purpose or toolchain notes"
              className="px-3 py-2 text-xs font-mono bg-[var(--atax-theme-canvas)] border border-[var(--atax-theme-node-border)] rounded-xs text-[var(--atax-theme-text)]"
            />
            <div className="flex justify-end gap-2 mt-1">
              <button
                type="button"
                onClick={() => setShowCreateModal(false)}
                className="px-3 py-1.5 text-xs font-mono uppercase border border-[var(--atax-theme-node-border)] rounded-xs cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="submit"
                className="px-3 py-1.5 text-xs font-mono uppercase bg-[var(--atax-theme-accent)] text-[#140D0B] font-semibold rounded-xs cursor-pointer"
              >
                Create Furnace
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
