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
import { BaseTransparentWidget } from '../../ui/BaseTransparentWidget';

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
  stdout: string;
  stderr: string;
  ok: boolean;
  exitCode: number;
  dispatched?: boolean;
  latencyMs: number;
}

interface FernaViewProps {
  refreshTick?: number;
  onLoadingChange?: (loading: boolean) => void;
  overlayTopOffsetPx?: number;
}

const CATEGORY_LABELS: Record<FernaShardCategory, string> = {
  ci: 'CI / Build',
  container: 'Container',
  worker: 'Worker',
};

export function FernaView({ refreshTick = 0, onLoadingChange, overlayTopOffsetPx = 74 }: FernaViewProps) {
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
        return null;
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
      const rawOk = Boolean(res.ok && data.ok);
      const rawOutput = res.ok
        ? String(data.output ?? data.stdout ?? data.stderr ?? '')
        : String(data.error || data.stderr || `Command failed (HTTP ${res.status})`);
      const stdout = typeof data.stdout === 'string' ? data.stdout : rawOk ? rawOutput : '';
      const stderr = typeof data.stderr === 'string' ? data.stderr : rawOk ? '' : rawOutput;
      const entry: FernaCliEntry = {
        id: `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        command: cmd,
        output: rawOutput || '(no output)',
        stdout,
        stderr,
        ok: rawOk,
        exitCode: typeof data.exitCode === 'number' ? data.exitCode : rawOk ? 0 : 1,
        dispatched: Boolean(data.dispatched),
        latencyMs: typeof data.latencyMs === 'number' ? data.latencyMs : 0,
      };
      setCliLogsByFurnace((prev) => ({
        ...prev,
        [selectedFurnace.id]: [...(prev[selectedFurnace.id] || []), entry].slice(-30),
      }));
      await Promise.all([loadOverview(), loadActivity(selectedFurnace.id)]);
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : 'Unable to execute Furnace command.';
      const entry: FernaCliEntry = {
        id: `${Date.now()}-err`,
        command: cmd,
        output: errMsg,
        stdout: '',
        stderr: errMsg,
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

  const renderFurnaceOverlay = (furnace: FernaFurnaceRecord) => (
    <div className="flex flex-col gap-3 text-xs font-mono">
      <div className="flex items-start justify-between gap-2 border-b border-white/[0.1] pb-2.5">
        <p className="text-[11px] text-white/70">{furnace.description || `${furnace.language} · ${furnace.framework}`}</p>
        <button type="button" onClick={() => void handleDeleteFurnace(furnace.id)} className="p-1 text-rose-300 hover:bg-rose-500/15 rounded-xs cursor-pointer shrink-0" title="Delete Furnace">
          <Trash2 className="w-4 h-4" />
        </button>
      </div>

      <div data-testid="ferna-loaded-repo" className="flex flex-col gap-1.5">
        <div className="flex items-center justify-between gap-2">
          <span className="inline-flex items-center gap-1 text-[10px] uppercase tracking-wider text-amber-300">
            <GitBranch className="w-3 h-3" /> Active Repository
          </span>
          {furnace.attachedRepoUrl && /^https?:\/\//i.test(furnace.attachedRepoUrl) && (
            <a href={furnace.attachedRepoUrl} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-[10px] text-amber-200 hover:underline">
              Open <ExternalLink className="w-3 h-3" />
            </a>
          )}
        </div>
        <div className="flex flex-wrap gap-1.5">
          <input type="text" value={repoInput} onChange={(e) => setRepoInput(e.target.value)} placeholder="https://github.com/owner/repo" className="flex-1 min-w-[160px] px-2 py-1 text-[11px] bg-white/[0.06] border border-white/15 rounded-xs text-white" />
          <input type="text" value={branchInput} onChange={(e) => setBranchInput(e.target.value)} placeholder="main" className="w-20 px-2 py-1 text-[11px] bg-white/[0.06] border border-white/15 rounded-xs text-white" />
          <button type="button" onClick={() => void handleSwapRepo()} className="px-2.5 py-1 text-[10px] uppercase border border-amber-400/50 text-amber-200 rounded-xs cursor-pointer">
            Save
          </button>
        </div>
      </div>

      <div className="border-t border-white/[0.1] pt-2.5 flex flex-col gap-2" data-testid="ferna-activity-terminal">
        <div className="flex items-center justify-between gap-2">
          <span className="inline-flex items-center gap-1 text-[10px] uppercase tracking-wider text-amber-300">
            <Terminal className="w-3 h-3" /> Activity &amp; CLI ({activity?.events.length ?? 0})
          </span>
          <div className="flex items-center gap-1.5">
            <button type="button" onClick={() => setLivePolling((prev) => !prev)} data-testid="ferna-activity-live-toggle" className={`px-2 py-0.5 text-[10px] uppercase rounded-xs border cursor-pointer ${livePolling ? 'border-emerald-400/60 text-emerald-300' : 'border-white/15 text-white/55'}`}>
              {livePolling ? 'Live On' : 'Live'}
            </button>
            <button type="button" onClick={() => void loadActivity(furnace.id)} data-testid="ferna-activity-refresh-btn" className="px-2 py-0.5 text-[10px] uppercase border border-white/15 text-white/60 rounded-xs inline-flex items-center gap-1 cursor-pointer">
              <RefreshCw className={`w-3 h-3 ${activityLoading ? 'animate-spin' : ''}`} /> Refresh
            </button>
          </div>
        </div>
        <div className="flex flex-wrap gap-1">
          {['help', 'status', 'repo', 'shards', 'skipo check .'].map((quickCmd) => (
            <button key={quickCmd} type="button" disabled={cliRunning} onClick={() => void handleRunFurnaceCli(quickCmd)} className="px-2 py-0.5 text-[10px] border border-white/15 text-white/65 hover:text-amber-200 rounded-xs cursor-pointer">
              {quickCmd}
            </button>
          ))}
        </div>
        <div className="bg-black/40 border border-white/10 rounded-xs p-2.5 text-[10.5px] text-slate-200 min-h-[140px] max-h-[220px] overflow-y-auto flex flex-col gap-1">
          {activityError ? (
            <div className="text-rose-300">{activityError}</div>
          ) : !activity || activity.events.length === 0 ? (
            <div className="text-white/50">[furnace@{furnace.slug}] Ready.</div>
          ) : (
            activity.events.slice(-15).map((ev) => (
              <div key={ev.id} className="leading-relaxed">
                <span className="text-white/40 mr-1.5">[{ev.source}]</span>
                <span className={ev.level === 'error' ? 'text-rose-300' : ev.level === 'warn' ? 'text-amber-200' : 'text-white/85'}>{ev.message}</span>
              </div>
            ))
          )}
          {(cliLogsByFurnace[furnace.id] || []).map((entry) => (
            <div key={entry.id} className="border-t border-white/[0.08] pt-1">
              <div className="flex items-center justify-between gap-2 text-amber-300">
                <span className="break-all">$ {entry.command}</span>
                <span className={`text-[10px] shrink-0 ${entry.ok ? 'text-emerald-300' : 'text-rose-300'}`}>
                  {entry.dispatched ? 'queued · ' : ''}exit {entry.exitCode}
                  {entry.latencyMs > 0 ? ` · ${entry.latencyMs}ms` : ''}
                </span>
              </div>
              {entry.stdout && (
                <pre className="whitespace-pre-wrap break-words text-slate-200">{entry.stdout}</pre>
              )}
              {entry.stderr && (
                <pre className="whitespace-pre-wrap break-words text-rose-300">{entry.stderr}</pre>
              )}
              {!entry.stdout && !entry.stderr && (
                <pre className={`whitespace-pre-wrap break-words ${entry.ok ? 'text-slate-200' : 'text-rose-300'}`}>{entry.output}</pre>
              )}
            </div>
          ))}
        </div>
        <form onSubmit={(e) => { e.preventDefault(); void handleRunFurnaceCli(); }} className="flex items-center gap-2 border border-white/15 bg-black/30 rounded-xs px-2.5 py-1.5">
          <span className="text-amber-300 shrink-0">$</span>
          <input type="text" value={cliInput} onChange={(e) => setCliInput(e.target.value)} onKeyDown={handleCliKeyDown} disabled={cliRunning} placeholder="help | status | skipo check ." data-testid="ferna-cli-input" className="flex-1 bg-transparent text-xs text-white placeholder:text-white/35 focus:outline-none" />
          <button type="submit" disabled={cliRunning || !cliInput.trim()} data-testid="ferna-cli-run-btn" className="px-2 py-0.5 text-[10px] uppercase bg-amber-400 text-[#140D0B] font-semibold rounded-xs disabled:opacity-40 cursor-pointer">
            Run
          </button>
        </form>
      </div>

      <div className="border-t border-white/[0.1] pt-2.5 flex flex-col gap-2">
        <div className="text-[10px] uppercase tracking-wider text-white/55">Attached Shards ({furnace.shards.length})</div>
        {furnace.shards.map((shard) => (
          <div key={shard.id} className="flex items-center justify-between gap-2 border-b border-white/[0.06] pb-1.5 text-[11px]">
            <span className="truncate text-white/85">{shard.label || shard.provider} · {CATEGORY_LABELS[shard.category]}</span>
            <button type="button" onClick={() => void handleRemoveShard(shard.id)} className="text-white/45 hover:text-rose-300 cursor-pointer">
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        ))}
        <div className="flex flex-wrap gap-1.5 pt-1">
          <select value={shardCategory} onChange={(e) => setShardCategory(e.target.value as FernaShardCategory)} className="px-2 py-1 text-[11px] bg-white/[0.06] border border-white/15 rounded-xs text-white">
            {FERNA_SHARD_CATEGORIES.map((c) => <option key={c} value={c}>{CATEGORY_LABELS[c]}</option>)}
          </select>
          <select value={shardProvider} onChange={(e) => setShardProvider(e.target.value)} className="px-2 py-1 text-[11px] bg-white/[0.06] border border-white/15 rounded-xs text-white">
            {categoryProviders.map((p) => <option key={p.id} value={p.id}>{p.label}</option>)}
          </select>
          <input type="text" value={shardLabel} onChange={(e) => setShardLabel(e.target.value)} placeholder="Label" className="flex-1 min-w-[90px] px-2 py-1 text-[11px] bg-white/[0.06] border border-white/15 rounded-xs text-white" />
          {shardProvider === 'atax_remote' && (
            <input type="text" value={shardWorkerId} onChange={(e) => setShardWorkerId(e.target.value)} placeholder="Worker ID" className="w-28 px-2 py-1 text-[11px] bg-white/[0.06] border border-white/15 rounded-xs text-white" />
          )}
          <button
            type="button"
            onClick={() => void handleAttachShard({ furnaceId: furnace.id, category: shardCategory, provider: shardProvider, label: shardLabel.trim() || undefined, remoteWorkerId: shardProvider === 'atax_remote' ? shardWorkerId.trim() : null })}
            className="px-2.5 py-1 text-[10px] uppercase bg-[var(--atax-theme-accent)] text-[#140D0B] font-semibold rounded-xs cursor-pointer"
          >
            + Shard
          </button>
        </div>
      </div>
    </div>
  );

  const floatingNotices = (
    <div className="flex flex-col gap-2 w-full">
      <BaseTransparentWidget variant="notice" data-testid="ferna-fmrl-policy-banner" className="px-3 py-2 flex flex-wrap items-center gap-2 text-[10px] font-mono">
        <span className="text-amber-300 font-semibold">{summary?.furnaceCount ?? 0} Furnaces</span>
        <span className="text-white/35">·</span>
        <span className="text-white/80">{summary?.activeShards ?? 0} Shards</span>
        <span className="text-white/35">·</span>
        <span className="text-white/75">{summary?.availableAccountCount ?? 0} Accounts</span>
        <span className="text-white/35">·</span>
        <span className="text-amber-200/80">FMRL last-resort · min {overview?.fmrlPolicy?.codespaceMinDeleteAgeDays ?? FERNA_FMRL_POLICY.codespaceMinDeleteAgeDays}d cooldown</span>
      </BaseTransparentWidget>
      {error && (
        <BaseTransparentWidget variant="notice" role="alert" className="px-3 py-2 text-[11px] font-mono text-rose-200">
          {error}
        </BaseTransparentWidget>
      )}
    </div>
  );

  return (
    <div className="relative h-full w-full" data-testid="ferna-view">
      <ConstellationTileGrid
        fullScreen
        overlayTopOffsetPx={overlayTopOffsetPx}
        groups={[
          {
            id: 'ferna-furnaces',
            label: 'Furnaces',
            subtitle: 'Swappable build & runtime environments',
            motif: 'cluster',
            tone: 'primary',
            onAdd: () => setShowCreateModal(true),
            addLabel: 'New Furnace',
            items: (overview?.furnaces || []).map((furnace) => ({
              id: furnace.id,
              title: furnace.name,
              shortLabel: shortConstellationLabel(furnace.name, 14),
              subtitle: furnace.language || furnace.stackProfile,
              description: furnace.attachedRepoUrl ? `${furnace.attachedRepoUrl} (${furnace.attachedRepoBranch || 'main'})` : furnace.framework || 'Any repo (swappable)',
              statusLabel:
                furnace.usage?.usagePercent != null ? `${furnace.usage.usagePercent}% used` : furnace.status,
              meta: `${furnace.usage?.activeShards ?? 0} shards · ${furnace.usage?.connectedAccounts ?? 0} accounts`,
              selected: furnace.id === selectedFurnaceId,
              icon: <Flame className="w-5 h-5" aria-hidden="true" />,
              ariaLabel: `Ferna Furnace ${furnace.name}`,
              dataAttributes: { 'data-testid': `ferna-furnace-tile-${furnace.slug}` },
              overlaySubtitle: `${furnace.status} · ${furnace.language || furnace.stackProfile}`,
              overlayWidthClass: 'w-[min(560px,calc(100vw-48px))]',
              overlayContent: renderFurnaceOverlay(furnace),
              onClick: () => setSelectedFurnaceId(furnace.id),
              onDoubleClick: () => setSelectedFurnaceId(furnace.id),
            })),
          },
          {
            id: 'ferna-accounts',
            label: 'Dev & Compute Accounts',
            subtitle: 'Vault CI/Container accounts & paired ATAX Remote workers',
            motif: 'orbit',
            tone: 'secondary',
            items: (overview?.accounts || []).map((acc) => ({
              id: `ferna-acc-${acc.id}`,
              title: acc.alias,
              shortLabel: shortConstellationLabel(acc.alias, 14),
              subtitle: `${acc.providerLabel} · ${CATEGORY_LABELS[acc.category]}`,
              description: acc.supportsDualUse ? 'Dual-use dev & compute account.' : `${acc.providerLabel} ${CATEGORY_LABELS[acc.category]} compute target.`,
              meta: acc.source === 'remote_worker' ? 'ATAX Remote' : 'Vault account',
              icon: acc.category === 'worker' ? <Server className="w-5 h-5" aria-hidden="true" /> : acc.category === 'container' ? <Box className="w-5 h-5" aria-hidden="true" /> : <Wrench className="w-5 h-5" aria-hidden="true" />,
              ariaLabel: `Ferna compute account ${acc.alias}`,
              overlayContent: selectedFurnace ? (
                <button
                  type="button"
                  onClick={() => void handleAttachShard({
                    furnaceId: selectedFurnace.id,
                    category: acc.category,
                    provider: acc.fernaProvider,
                    providerAccountId: acc.source === 'vault' ? acc.id.split(':')[0] : null,
                    remoteWorkerId: acc.remoteWorkerId || null,
                    label: `${acc.providerLabel} (${acc.alias})`,
                    quotaUsed: acc.quotaUsed ?? null,
                    quotaTotal: acc.quotaTotal ?? null,
                    quotaUnit: acc.quotaUnit ?? null,
                  })}
                  className="w-full rounded-xs border border-amber-400/40 bg-amber-500/15 px-3 py-2 text-xs font-mono uppercase text-amber-100 hover:bg-amber-500/25 cursor-pointer"
                >
                  + Attach to {selectedFurnace.name}
                </button>
              ) : (
                <p className="text-xs font-mono text-white/60">Select a Furnace first to attach this compute account.</p>
              ),
            })),
          },
        ] as ConstellationMenuGroup[]}
        ariaLabel="Ferna Constellation Menu"
        canvasTitle="Ferna"
        canvasSubtitle="Click to center · Double-click for repo, CLI & shards"
        canvasTestId="ferna-constellation-canvas"
        selectedItemId={selectedFurnaceId}
        onSelectItem={setSelectedFurnaceId}
        floatingNotices={floatingNotices}
        headerActions={
          <div className="flex items-center gap-3">
            <button type="button" onClick={() => void loadOverview()} className="inline-flex items-center gap-1 text-[11px] font-sans uppercase tracking-[0.08em] text-white/65 hover:text-white cursor-pointer">
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} /> Refresh
            </button>
            <button type="button" onClick={() => setShowCreateModal(true)} data-testid="ferna-create-furnace-btn" className="inline-flex items-center gap-1 text-[11px] font-sans uppercase tracking-[0.08em] text-amber-300 hover:text-amber-200 cursor-pointer">
              <Plus className="w-3.5 h-3.5" /> New Furnace
            </button>
          </div>
        }
        onAdd={() => setShowCreateModal(true)}
        addLabel="New Furnace"
        emptyText="No Furnaces or compute accounts detected yet. Use + to create a Furnace."
      />

      {showCreateModal && (
        <div className="fixed inset-0 z-50 bg-black/50 backdrop-blur-[2px] flex items-center justify-center p-4">
          <BaseTransparentWidget as="form" variant="overlay" onSubmit={handleCreateFurnace} className="w-full max-w-md p-5 flex flex-col gap-3">
            <div className="flex items-center justify-between">
              <h3 className="font-display text-sm font-bold uppercase tracking-wider text-white">New Ferna Furnace</h3>
              <button type="button" onClick={() => setShowCreateModal(false)} className="text-white/60 hover:text-white cursor-pointer">
                <X className="w-4 h-4" />
              </button>
            </div>
            <input type="text" required value={newName} onChange={(e) => setNewName(e.target.value)} placeholder="Furnace name (e.g. TypeScript Web Furnace)" className="px-3 py-2 text-xs font-mono bg-white/[0.06] border border-white/15 rounded-xs text-white" />
            <select value={newStack} onChange={(e) => setNewStack(e.target.value)} className="px-3 py-2 text-xs font-mono bg-white/[0.06] border border-white/15 rounded-xs text-white">
              {FERNA_STACK_PROFILES.map((profile) => (
                <option key={profile.id} value={profile.id}>{profile.label} ({profile.language} · {profile.framework})</option>
              ))}
            </select>
            <input type="text" value={newRepoUrl} onChange={(e) => setNewRepoUrl(e.target.value)} placeholder="Optional initial repo URL (swappable anytime)" className="px-3 py-2 text-xs font-mono bg-white/[0.06] border border-white/15 rounded-xs text-white" />
            <textarea rows={2} value={newDescription} onChange={(e) => setNewDescription(e.target.value)} placeholder="Environment purpose or toolchain notes" className="px-3 py-2 text-xs font-mono bg-white/[0.06] border border-white/15 rounded-xs text-white" />
            <div className="flex justify-end gap-2 mt-1">
              <button type="button" onClick={() => setShowCreateModal(false)} className="px-3 py-1.5 text-xs font-mono uppercase border border-white/15 text-white/75 rounded-xs cursor-pointer">Cancel</button>
              <button type="submit" className="px-3 py-1.5 text-xs font-mono uppercase bg-[var(--atax-theme-accent)] text-[#140D0B] font-semibold rounded-xs cursor-pointer">Create Furnace</button>
            </div>
          </BaseTransparentWidget>
        </div>
      )}
    </div>
  );
}
