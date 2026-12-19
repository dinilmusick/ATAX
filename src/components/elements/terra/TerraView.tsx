import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  ExternalLink,
  GitBranch,
  Globe,
  Link2,
  Mountain,
  Pause,
  Play,
  Plus,
  RefreshCw,
  RotateCcw,
  Terminal,
  Trash2,
  X,
} from 'lucide-react';
import {
  TERRA_BURROW_LINK_MODES,
  TERRA_PROVIDER_CATALOG,
  TERRA_SHARD_CATEGORIES,
  type TerraBurrowAction,
  type TerraBurrowLinkMode,
  type TerraBurrowRecord,
  type TerraShardCategory,
} from '../../../../shared/elements/terra/contract.mjs';
import type { CapabilityRecord } from '../../../types/substrate';

interface TerraAccountCandidate {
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

interface TerraOverviewPayload {
  element: 'terra';
  unitName: 'Burrow';
  burrows: TerraBurrowRecord[];
  accounts: TerraAccountCandidate[];
  summary: {
    burrowCount: number;
    linkedCapabilityCount: number;
    totalShards: number;
    activeShards: number;
    connectedAccounts: number;
    healthyShards: number;
    byCategory: Record<TerraShardCategory, number>;
    usagePercent: number | null;
    usageState: 'measured' | 'unavailable';
    availableAccountCount: number;
  };
  fetchedAt: string;
}

interface TerraViewProps {
  refreshTick?: number;
  onLoadingChange?: (loading: boolean) => void;
}

interface TerraTerminalEntry {
  id: string;
  command: string;
  output: string;
  ok: boolean;
  exitCode: number;
  statusCode: number | null;
  latencyMs: number;
  executedAt: string;
}

const CATEGORY_LABELS: Record<TerraShardCategory, string> = {
  edge: 'Edge',
  hosting: 'Hosting',
  container: 'Container',
  worker: 'Worker',
};

function defaultTabForBurrow(burrow: TerraBurrowRecord | null | undefined): 'controls' | 'ui' | 'shell' {
  if (!burrow) return 'controls';
  if (burrow.uiEnabled && burrow.appUrl) return 'ui';
  if (!burrow.uiEnabled) return 'shell';
  return 'controls';
}

export function TerraView({ refreshTick = 0, onLoadingChange }: TerraViewProps) {
  const [overview, setOverview] = useState<TerraOverviewPayload | null>(null);
  const [capabilities, setCapabilities] = useState<CapabilityRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [selectedBurrowId, setSelectedBurrowId] = useState<string | null>(null);
  const [inspectorTab, setInspectorTab] = useState<'controls' | 'ui' | 'shell'>('controls');
  const [showCreateModal, setShowCreateModal] = useState(false);

  // Backend CLI / Shell state (keyed by burrow ID)
  const [terminalLogsByBurrow, setTerminalLogsByBurrow] = useState<Record<string, TerraTerminalEntry[]>>({});
  const [terminalInput, setTerminalInput] = useState('');
  const [terminalRunning, setTerminalRunning] = useState(false);
  const [cmdHistory, setCmdHistory] = useState<string[]>([]);
  const [historyIndex, setHistoryIndex] = useState<number>(-1);
  const terminalEndRef = useRef<HTMLDivElement | null>(null);

  // Create Burrow form
  const [newName, setNewName] = useState('');
  const [newAppUrl, setNewAppUrl] = useState('');
  const [newRepoUrl, setNewRepoUrl] = useState('');
  const [newDescription, setNewDescription] = useState('');
  const [newUiEnabled, setNewUiEnabled] = useState(true);

  // Link Capability form
  const [selectedCapId, setSelectedCapId] = useState('');
  const [linkMode, setLinkMode] = useState<TerraBurrowLinkMode>('endpoint');
  const [endpointPath, setEndpointPath] = useState('');

  // Manual Terra Shard form
  const [shardCategory, setShardCategory] = useState<TerraShardCategory>('edge');
  const [shardProvider, setShardProvider] = useState('cloudflare_workers');
  const [shardLabel, setShardLabel] = useState('');

  const loadAll = useCallback(async () => {
    setLoading(true);
    onLoadingChange?.(true);
    setError(null);
    try {
      const [terraRes, capRes] = await Promise.all([
        fetch('/api/terra/overview', { credentials: 'include', cache: 'no-store' }),
        fetch('/api/substrate/capabilities', { credentials: 'include', cache: 'no-store' }).catch(() => null),
      ]);
      const terraData = await terraRes.json();
      if (!terraRes.ok) throw new Error(terraData.error || `Terra overview failed (${terraRes.status})`);
      setOverview(terraData as TerraOverviewPayload);
      setSelectedBurrowId((prev) => {
        if (prev && (terraData.burrows || []).some((b: TerraBurrowRecord) => b.id === prev)) return prev;
        const first = terraData.burrows?.[0] || null;
        if (first) setInspectorTab(defaultTabForBurrow(first));
        return first?.id || null;
      });
      if (capRes && capRes.ok) {
        const capData = await capRes.json();
        const caps = Array.isArray(capData?.capabilities) ? (capData.capabilities as CapabilityRecord[]) : [];
        setCapabilities(caps);
        if (!selectedCapId && caps[0]?.id) setSelectedCapId(caps[0].id);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load Terra Burrows.');
    } finally {
      setLoading(false);
      onLoadingChange?.(false);
    }
  }, [onLoadingChange, selectedCapId]);

  useEffect(() => {
    void loadAll();
  }, [loadAll, refreshTick]);

  const selectedBurrow = useMemo(
    () => overview?.burrows.find((b) => b.id === selectedBurrowId) || null,
    [overview, selectedBurrowId]
  );

  const categoryProviders = useMemo(
    () => Object.values(TERRA_PROVIDER_CATALOG).filter((p) => p.category === shardCategory),
    [shardCategory]
  );

  useEffect(() => {
    if (categoryProviders.length && !categoryProviders.some((p) => p.id === shardProvider)) {
      setShardProvider(categoryProviders[0].id);
    }
  }, [categoryProviders, shardProvider]);

  const handleCreateBurrow = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newName.trim()) return;
    setError(null);
    try {
      const res = await fetch('/api/terra/burrows', {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: newName.trim(),
          appUrl: newAppUrl.trim() || null,
          coreRepoUrl: newRepoUrl.trim() || null,
          description: newDescription.trim(),
          uiEnabled: newUiEnabled,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to create Burrow');
      setNewName('');
      setNewAppUrl('');
      setNewRepoUrl('');
      setNewDescription('');
      setShowCreateModal(false);
      await loadAll();
      if (data.burrow?.id) {
        setSelectedBurrowId(data.burrow.id);
        setInspectorTab(defaultTabForBurrow(data.burrow as TerraBurrowRecord));
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to create Burrow');
    }
  };

  const handleDeleteBurrow = async (id: string) => {
    setError(null);
    try {
      const res = await fetch(`/api/terra/burrows/${encodeURIComponent(id)}`, { method: 'DELETE', credentials: 'include' });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to delete Burrow');
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to delete Burrow');
    }
  };

  const handleBurrowAction = async (burrowId: string, action: TerraBurrowAction) => {
    setError(null);
    try {
      const res = await fetch(`/api/terra/burrows/${encodeURIComponent(burrowId)}/action`, {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || `Burrow action "${action}" failed`);
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : `Burrow action "${action}" failed`);
    }
  };

  const handleAttachShard = async (payload: {
    burrowId: string;
    category: TerraShardCategory;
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
      const res = await fetch(`/api/terra/burrows/${encodeURIComponent(payload.burrowId)}/shards`, {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to attach Terra Shard');
      setShardLabel('');
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to attach Terra Shard');
    }
  };

  const handleRemoveShard = async (shardId: string) => {
    setError(null);
    try {
      const res = await fetch(`/api/terra/shards/${encodeURIComponent(shardId)}`, { method: 'DELETE', credentials: 'include' });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to remove Terra Shard');
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to remove Terra Shard');
    }
  };

  const handleLinkCapability = async () => {
    if (!selectedBurrow || !selectedCapId) return;
    const cap = capabilities.find((c) => c.id === selectedCapId);
    setError(null);
    try {
      const res = await fetch(`/api/terra/burrows/${encodeURIComponent(selectedBurrow.id)}/capabilities`, {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          capabilityId: selectedCapId,
          capabilitySlug: cap?.slug || selectedCapId,
          capabilityName: cap?.name || selectedCapId,
          linkMode,
          endpointPath: endpointPath.trim(),
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to link capability');
      setEndpointPath('');
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to link capability');
    }
  };

  const handleUnlinkCapability = async (burrowId: string, capabilityId: string) => {
    setError(null);
    try {
      const res = await fetch(
        `/api/terra/burrows/${encodeURIComponent(burrowId)}/capabilities/${encodeURIComponent(capabilityId)}`,
        { method: 'DELETE', credentials: 'include' }
      );
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to unlink capability');
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to unlink capability');
    }
  };

  const handleSelectBurrow = (burrow: TerraBurrowRecord) => {
    setSelectedBurrowId(burrow.id);
    setInspectorTab(defaultTabForBurrow(burrow));
  };

  const handleRunTerminalCommand = async (rawCmd?: string) => {
    if (!selectedBurrow || terminalRunning) return;
    const cmd = String(rawCmd ?? terminalInput).trim();
    if (!cmd) return;

    if (cmd.toLowerCase() === 'clear') {
      setTerminalLogsByBurrow((prev) => ({ ...prev, [selectedBurrow.id]: [] }));
      setTerminalInput('');
      return;
    }

    setTerminalRunning(true);
    setTerminalInput('');
    setCmdHistory((prev) => [cmd, ...prev.filter((c) => c !== cmd)].slice(0, 40));
    setHistoryIndex(-1);

    try {
      const res = await fetch(`/api/terra/burrows/${encodeURIComponent(selectedBurrow.id)}/exec`, {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ command: cmd }),
      });
      const data = await res.json();
      const entry: TerraTerminalEntry = {
        id: `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        command: cmd,
        output: res.ok
          ? String(data.output || '(no output)')
          : String(data.error || `Command failed (HTTP ${res.status})`),
        ok: Boolean(res.ok && data.ok),
        exitCode: typeof data.exitCode === 'number' ? data.exitCode : res.ok ? 0 : 1,
        statusCode: typeof data.statusCode === 'number' ? data.statusCode : null,
        latencyMs: typeof data.latencyMs === 'number' ? data.latencyMs : 0,
        executedAt: String(data.executedAt || new Date().toISOString()),
      };
      setTerminalLogsByBurrow((prev) => ({
        ...prev,
        [selectedBurrow.id]: [...(prev[selectedBurrow.id] || []), entry].slice(-50),
      }));
      if (data.burrow) {
        void loadAll();
      }
      setTimeout(() => terminalEndRef.current?.scrollIntoView({ behavior: 'smooth' }), 30);
    } catch (err) {
      const entry: TerraTerminalEntry = {
        id: `${Date.now()}-err`,
        command: cmd,
        output: err instanceof Error ? err.message : 'Unable to execute Burrow command.',
        ok: false,
        exitCode: 1,
        statusCode: null,
        latencyMs: 0,
        executedAt: new Date().toISOString(),
      };
      setTerminalLogsByBurrow((prev) => ({
        ...prev,
        [selectedBurrow.id]: [...(prev[selectedBurrow.id] || []), entry].slice(-50),
      }));
    } finally {
      setTerminalRunning(false);
    }
  };

  const handleTerminalKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'ArrowUp') {
      if (cmdHistory.length === 0) return;
      e.preventDefault();
      const next = Math.min(historyIndex + 1, cmdHistory.length - 1);
      setHistoryIndex(next);
      setTerminalInput(cmdHistory[next] || '');
    } else if (e.key === 'ArrowDown') {
      if (historyIndex <= 0) {
        setHistoryIndex(-1);
        setTerminalInput('');
        return;
      }
      e.preventDefault();
      const next = historyIndex - 1;
      setHistoryIndex(next);
      setTerminalInput(cmdHistory[next] || '');
    }
  };

  const summary = overview?.summary;

  return (
    <div className="flex flex-col gap-5" data-testid="terra-view">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--atax-theme-node-border)] pb-4">
        <div className="flex items-center gap-3">
          <div className="w-9 h-9 rounded-sm border border-emerald-500/40 bg-emerald-500/10 flex items-center justify-center text-emerald-400">
            <Mountain className="w-5 h-5" />
          </div>
          <div>
            <h1 className="font-display text-lg font-bold tracking-wider uppercase text-[var(--atax-theme-node-text)]">
              Terra · Burrows
            </h1>
            <p className="text-xs text-[var(--atax-theme-text-muted)]">
              Earth element — deployed apps with live UI access, controls, deployment shards, and direct ATAX Capability links.
            </p>
          </div>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => void loadAll()}
            className="px-3 py-1.5 text-xs font-mono uppercase tracking-wider border border-[var(--atax-theme-node-border)] bg-[var(--atax-theme-canvas-panel)] text-[var(--atax-theme-text)] hover:border-[var(--atax-theme-accent)] rounded-xs inline-flex items-center gap-1.5 cursor-pointer"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            Refresh
          </button>
          <button
            type="button"
            onClick={() => setShowCreateModal(true)}
            data-testid="terra-create-burrow-btn"
            className="px-3 py-1.5 text-xs font-mono uppercase tracking-wider bg-[var(--atax-theme-accent)] text-[#140D0B] font-semibold rounded-xs inline-flex items-center gap-1.5 cursor-pointer"
          >
            <Plus className="w-3.5 h-3.5" />
            New Burrow
          </button>
        </div>
      </div>

      {error && (
        <div className="border border-rose-500/40 bg-rose-500/10 text-rose-200 px-3 py-2 rounded-xs text-xs font-mono">
          {error}
        </div>
      )}

      {/* Summary KPI Row */}
      <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
        <div className="border border-[var(--atax-theme-node-border)] bg-[var(--atax-theme-canvas-panel)] p-3 rounded-sm">
          <div className="text-[10px] font-mono uppercase tracking-wider text-[var(--atax-theme-text-muted)]">Burrows</div>
          <div className="text-xl font-display font-bold text-[var(--atax-theme-node-text)] mt-1">
            {summary?.burrowCount ?? 0}
          </div>
        </div>
        <div className="border border-[var(--atax-theme-node-border)] bg-[var(--atax-theme-canvas-panel)] p-3 rounded-sm">
          <div className="text-[10px] font-mono uppercase tracking-wider text-[var(--atax-theme-text-muted)]">Terra Shards</div>
          <div className="text-xl font-display font-bold text-[var(--atax-theme-node-text)] mt-1">
            {summary?.activeShards ?? 0}
            <span className="text-xs font-mono text-[var(--atax-theme-text-muted)] ml-2">
              Edge {summary?.byCategory.edge ?? 0} · Host {summary?.byCategory.hosting ?? 0} · Cont {summary?.byCategory.container ?? 0}
            </span>
          </div>
        </div>
        <div className="border border-[var(--atax-theme-node-border)] bg-[var(--atax-theme-canvas-panel)] p-3 rounded-sm">
          <div className="text-[10px] font-mono uppercase tracking-wider text-[var(--atax-theme-text-muted)]">Linked Capabilities</div>
          <div className="text-xl font-display font-bold text-emerald-400 mt-1">
            {summary?.linkedCapabilityCount ?? 0}
          </div>
        </div>
        <div className="border border-[var(--atax-theme-node-border)] bg-[var(--atax-theme-canvas-panel)] p-3 rounded-sm">
          <div className="text-[10px] font-mono uppercase tracking-wider text-[var(--atax-theme-text-muted)]">Deployment Accounts</div>
          <div className="text-xl font-display font-bold text-[var(--atax-theme-node-text)] mt-1">
            {summary?.availableAccountCount ?? 0}
          </div>
        </div>
      </div>

      {/* Burrow Tile Menu + Detail/UI Inspector */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
        {/* Burrow Tile Menu */}
        <div className="lg:col-span-5 flex flex-col gap-3">
          <h2 className="text-xs font-mono uppercase tracking-wider text-[var(--atax-theme-text-muted)]">
            Deployed App Burrows ({overview?.burrows.length ?? 0})
          </h2>
          {!overview?.burrows.length && !loading ? (
            <div className="border border-dashed border-[var(--atax-theme-node-border)] bg-[var(--atax-theme-canvas-panel)] p-6 rounded-sm text-center">
              <Mountain className="w-6 h-6 mx-auto mb-2 text-emerald-400/70" />
              <p className="text-xs text-[var(--atax-theme-text-muted)]">
                No Burrows deployed yet. Create a Burrow for your deployed app to access its UI, controls, and link it directly to ATAX Capabilities.
              </p>
            </div>
          ) : (
            <div className="grid grid-cols-1 gap-2.5">
              {(overview?.burrows || []).map((burrow) => {
                const active = burrow.id === selectedBurrowId;
                const isFrontend = Boolean(burrow.uiEnabled && burrow.appUrl);
                return (
                  <div
                    key={burrow.id}
                    role="button"
                    tabIndex={0}
                    onClick={() => handleSelectBurrow(burrow)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        handleSelectBurrow(burrow);
                      }
                    }}
                    data-testid={`terra-burrow-tile-${burrow.slug}`}
                    className={`text-left border p-3.5 rounded-sm transition-colors cursor-pointer ${
                      active
                        ? 'border-emerald-400 bg-emerald-500/10'
                        : 'border-[var(--atax-theme-node-border)] bg-[var(--atax-theme-canvas-panel)] hover:border-emerald-400/50'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-display text-sm font-bold text-[var(--atax-theme-node-text)]">
                        {burrow.name}
                      </span>
                      <div className="flex items-center gap-1.5 shrink-0">
                        <span
                          className={`text-[10px] font-mono uppercase px-1.5 py-0.5 rounded-xs border ${
                            burrow.uiEnabled
                              ? 'border-emerald-400/35 bg-emerald-500/10 text-emerald-300'
                              : 'border-sky-400/35 bg-sky-500/10 text-sky-300'
                          }`}
                        >
                          {burrow.uiEnabled ? 'Frontend UI' : 'Backend CLI'}
                        </span>
                        <span className="text-[10px] font-mono uppercase px-1.5 py-0.5 rounded-xs border border-emerald-400/30 text-emerald-300">
                          {burrow.status}
                        </span>
                      </div>
                    </div>
                    {burrow.appUrl && (
                      <div className="text-[11px] font-mono text-emerald-300/80 truncate mt-1">
                        {burrow.appUrl}
                      </div>
                    )}
                    <div className="mt-2 flex flex-wrap items-center justify-between gap-2 text-[10px] font-mono text-[var(--atax-theme-text-muted)]">
                      <div className="flex flex-wrap items-center gap-2">
                        <span>{burrow.usage.activeShards} shards</span>
                        <span>·</span>
                        <span className="text-emerald-300">{burrow.linkedCapabilities.length} capabilities</span>
                      </div>
                      {isFrontend && burrow.appUrl ? (
                        <div className="flex items-center gap-1.5">
                          <a
                            href={burrow.appUrl}
                            target="_blank"
                            rel="noreferrer"
                            onClick={(e) => e.stopPropagation()}
                            data-testid={`terra-burrow-frontend-link-${burrow.slug}`}
                            className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-xs border border-emerald-400/40 bg-emerald-500/15 text-emerald-200 hover:bg-emerald-500/25"
                          >
                            Open Frontend <ExternalLink className="w-2.5 h-2.5" />
                          </a>
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              setSelectedBurrowId(burrow.id);
                              setInspectorTab('shell');
                            }}
                            data-testid={`terra-burrow-cli-btn-${burrow.slug}`}
                            className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-xs border border-sky-400/40 bg-sky-500/10 text-sky-300 hover:bg-sky-500/20 cursor-pointer"
                            title="Open Backend CLI"
                          >
                            <Terminal className="w-2.5 h-2.5" /> CLI
                          </button>
                        </div>
                      ) : !burrow.uiEnabled ? (
                        <span className="inline-flex items-center gap-1 text-sky-300">
                          <Terminal className="w-3 h-3" /> Shell Ready
                        </span>
                      ) : null}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>

        {/* Selected Burrow Inspector */}
        <div className="lg:col-span-7 border border-[var(--atax-theme-node-border)] bg-[var(--atax-theme-canvas-panel)] rounded-sm p-4 flex flex-col gap-4">
          {selectedBurrow ? (
            <>
              <div className="flex flex-wrap items-start justify-between gap-3 border-b border-[var(--atax-theme-node-border)] pb-3">
                <div>
                  <div className="flex items-center gap-2">
                    <h2 className="font-display text-base font-bold text-[var(--atax-theme-node-text)]">
                      {selectedBurrow.name}
                    </h2>
                    <span className="text-[10px] font-mono uppercase px-1.5 py-0.5 rounded-xs bg-emerald-500/15 text-emerald-300 border border-emerald-500/30">
                      {selectedBurrow.status} · {selectedBurrow.healthStatus}
                    </span>
                  </div>
                  {selectedBurrow.description && (
                    <p className="text-xs text-[var(--atax-theme-text-muted)] mt-1">{selectedBurrow.description}</p>
                  )}
                  {selectedBurrow.coreRepoUrl && (
                    <div className="flex items-center gap-1.5 text-[10px] font-mono text-[var(--atax-theme-text-muted)] mt-1">
                      <GitBranch className="w-3 h-3" />
                      <span>{selectedBurrow.coreRepoUrl}</span>
                    </div>
                  )}
                </div>
                <div className="flex flex-wrap items-center gap-1.5">
                  {selectedBurrow.uiEnabled && selectedBurrow.appUrl && (
                    <button
                      type="button"
                      onClick={() => setInspectorTab('ui')}
                      className={`px-2.5 py-1 text-[11px] font-mono uppercase rounded-xs border cursor-pointer ${
                        inspectorTab === 'ui'
                          ? 'border-emerald-400 bg-emerald-500/15 text-emerald-200'
                          : 'border-[var(--atax-theme-node-border)] text-[var(--atax-theme-text-muted)]'
                      }`}
                    >
                      Live App UI
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => setInspectorTab('shell')}
                    data-testid="terra-shell-tab-btn"
                    className={`px-2.5 py-1 text-[11px] font-mono uppercase rounded-xs border inline-flex items-center gap-1 cursor-pointer ${
                      inspectorTab === 'shell'
                        ? 'border-sky-400 bg-sky-500/15 text-sky-200'
                        : 'border-[var(--atax-theme-node-border)] text-[var(--atax-theme-text-muted)]'
                    }`}
                  >
                    <Terminal className="w-3 h-3" />
                    Shell / CLI
                  </button>
                  <button
                    type="button"
                    onClick={() => setInspectorTab('controls')}
                    className={`px-2.5 py-1 text-[11px] font-mono uppercase rounded-xs border cursor-pointer ${
                      inspectorTab === 'controls'
                        ? 'border-emerald-400 bg-emerald-500/15 text-emerald-200'
                        : 'border-[var(--atax-theme-node-border)] text-[var(--atax-theme-text-muted)]'
                    }`}
                  >
                    Controls &amp; Links
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleDeleteBurrow(selectedBurrow.id)}
                    className="p-1.5 text-rose-400 hover:bg-rose-500/10 rounded-xs cursor-pointer"
                    title="Delete Burrow"
                  >
                    <Trash2 className="w-4 h-4" />
                  </button>
                </div>
              </div>

              {inspectorTab === 'ui' && selectedBurrow.appUrl ? (
                <div className="flex flex-col gap-2">
                  <div className="flex items-center justify-between text-xs font-mono">
                    <span className="text-emerald-300 truncate">{selectedBurrow.appUrl}</span>
                    <a
                      href={selectedBurrow.appUrl}
                      target="_blank"
                      rel="noreferrer"
                      className="inline-flex items-center gap-1 text-[11px] text-[var(--atax-theme-accent)] hover:underline"
                    >
                      Open in Tab <ExternalLink className="w-3 h-3" />
                    </a>
                  </div>
                  <iframe
                    title={`${selectedBurrow.name} Live UI`}
                    src={selectedBurrow.appUrl}
                    className="w-full min-h-[420px] rounded-xs border border-[var(--atax-theme-node-border)] bg-white"
                  />
                </div>
              ) : inspectorTab === 'shell' ? (
                <div className="flex flex-col gap-2.5" data-testid="terra-burrow-terminal">
                  <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] font-mono">
                    <div className="flex items-center gap-2 text-sky-300">
                      <Terminal className="w-3.5 h-3.5" />
                      <span>burrow@{selectedBurrow.slug}</span>
                      {selectedBurrow.appUrl && (
                        <span className="text-[var(--atax-theme-text-muted)] truncate max-w-[260px]">
                          ({selectedBurrow.appUrl})
                        </span>
                      )}
                    </div>
                    <div className="flex flex-wrap items-center gap-1">
                      {['help', 'status', 'health', 'GET /', 'clear'].map((quickCmd) => (
                        <button
                          key={quickCmd}
                          type="button"
                          disabled={terminalRunning}
                          onClick={() => void handleRunTerminalCommand(quickCmd)}
                          className="px-2 py-0.5 text-[10px] font-mono border border-[var(--atax-theme-node-border)] bg-[var(--atax-theme-canvas)] text-[var(--atax-theme-text-muted)] hover:border-sky-400 hover:text-sky-200 rounded-xs cursor-pointer"
                        >
                          {quickCmd}
                        </button>
                      ))}
                    </div>
                  </div>
                  <div className="bg-[#0B0F14] border border-slate-800 rounded-xs p-3 font-mono text-xs text-slate-200 min-h-[280px] max-h-[420px] overflow-y-auto flex flex-col gap-2.5">
                    {(terminalLogsByBurrow[selectedBurrow.id] || []).length === 0 ? (
                      <div className="text-slate-400 leading-relaxed">
                        <div>Connected to Terra Burrow CLI for <span className="text-sky-300">{selectedBurrow.name}</span>.</div>
                        <div className="mt-1 text-[11px] text-slate-500">
                          Type <span className="text-slate-300">help</span>, <span className="text-slate-300">status</span>, <span className="text-slate-300">health</span>, or run HTTP commands like <span className="text-slate-300">GET /health</span> or <span className="text-slate-300">POST /api/run {'{"ping":true}'}</span>.
                        </div>
                      </div>
                    ) : (
                      (terminalLogsByBurrow[selectedBurrow.id] || []).map((entry) => (
                        <div key={entry.id} className="flex flex-col gap-1 border-b border-slate-800/70 pb-2 last:border-b-0">
                          <div className="flex items-center justify-between gap-2">
                            <div className="text-sky-300 break-all">
                              <span className="text-emerald-400">burrow@{selectedBurrow.slug}:~$</span> {entry.command}
                            </div>
                            <span className={`text-[10px] shrink-0 ${entry.ok ? 'text-emerald-400' : 'text-rose-400'}`}>
                              {entry.statusCode ? `HTTP ${entry.statusCode}` : `exit ${entry.exitCode}`} · {entry.latencyMs}ms
                            </span>
                          </div>
                          <pre className={`whitespace-pre-wrap break-words text-[11px] leading-relaxed ${entry.ok ? 'text-slate-200' : 'text-rose-300'}`}>
                            {entry.output}
                          </pre>
                        </div>
                      ))
                    )}
                    <div ref={terminalEndRef} />
                  </div>
                  <form
                    onSubmit={(e) => {
                      e.preventDefault();
                      void handleRunTerminalCommand();
                    }}
                    className="flex items-center gap-2 bg-[#0B0F14] border border-slate-800 focus-within:border-sky-400 rounded-xs px-3 py-2"
                  >
                    <span className="font-mono text-xs text-emerald-400 shrink-0">
                      burrow@{selectedBurrow.slug}:~$
                    </span>
                    <input
                      type="text"
                      value={terminalInput}
                      onChange={(e) => setTerminalInput(e.target.value)}
                      onKeyDown={handleTerminalKeyDown}
                      disabled={terminalRunning}
                      placeholder="status | health | GET / | POST /api/... {json}"
                      data-testid="terra-terminal-input"
                      className="flex-1 bg-transparent font-mono text-xs text-slate-100 placeholder:text-slate-500 focus:outline-none"
                    />
                    <button
                      type="submit"
                      disabled={terminalRunning || !terminalInput.trim()}
                      data-testid="terra-terminal-run-btn"
                      className="px-2.5 py-1 text-[11px] font-mono uppercase bg-sky-500 text-slate-950 font-semibold rounded-xs disabled:opacity-40 cursor-pointer"
                    >
                      {terminalRunning ? 'Running...' : 'Run'}
                    </button>
                  </form>
                </div>
              ) : (
                <>
                  {/* Burrow Controls */}
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onClick={() => void handleBurrowAction(selectedBurrow.id, 'health_check')}
                      className="px-2.5 py-1.5 text-[11px] font-mono uppercase border border-[var(--atax-theme-node-border)] hover:border-emerald-400 rounded-xs inline-flex items-center gap-1.5 cursor-pointer"
                    >
                      <Activity className="w-3.5 h-3.5 text-emerald-400" />
                      Health Check
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleBurrowAction(selectedBurrow.id, 'redeploy')}
                      className="px-2.5 py-1.5 text-[11px] font-mono uppercase border border-[var(--atax-theme-node-border)] hover:border-emerald-400 rounded-xs inline-flex items-center gap-1.5 cursor-pointer"
                    >
                      <RefreshCw className="w-3.5 h-3.5 text-emerald-400" />
                      Redeploy
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleBurrowAction(selectedBurrow.id, 'restart')}
                      className="px-2.5 py-1.5 text-[11px] font-mono uppercase border border-[var(--atax-theme-node-border)] hover:border-emerald-400 rounded-xs inline-flex items-center gap-1.5 cursor-pointer"
                    >
                      <RotateCcw className="w-3.5 h-3.5 text-emerald-400" />
                      Restart
                    </button>
                    {selectedBurrow.status === 'paused' ? (
                      <button
                        type="button"
                        onClick={() => void handleBurrowAction(selectedBurrow.id, 'resume')}
                        className="px-2.5 py-1.5 text-[11px] font-mono uppercase border border-emerald-400/50 text-emerald-300 rounded-xs inline-flex items-center gap-1.5 cursor-pointer"
                      >
                        <Play className="w-3.5 h-3.5" />
                        Resume
                      </button>
                    ) : (
                      <button
                        type="button"
                        onClick={() => void handleBurrowAction(selectedBurrow.id, 'pause')}
                        className="px-2.5 py-1.5 text-[11px] font-mono uppercase border border-[var(--atax-theme-node-border)] hover:border-amber-400 rounded-xs inline-flex items-center gap-1.5 cursor-pointer"
                      >
                        <Pause className="w-3.5 h-3.5 text-amber-400" />
                        Pause
                      </button>
                    )}
                    {selectedBurrow.appUrl && (
                      <a
                        href={selectedBurrow.appUrl}
                        target="_blank"
                        rel="noreferrer"
                        className="px-2.5 py-1.5 text-[11px] font-mono uppercase bg-emerald-500/15 border border-emerald-400/40 text-emerald-200 rounded-xs inline-flex items-center gap-1.5"
                      >
                        <Globe className="w-3.5 h-3.5" />
                        Open App
                      </a>
                    )}
                  </div>

                  {/* Direct Capability Links */}
                  <div className="flex flex-col gap-2 border-t border-[var(--atax-theme-node-border)] pt-3">
                    <div className="flex items-center gap-1.5 text-[10px] font-mono uppercase tracking-wider text-emerald-300">
                      <Link2 className="w-3.5 h-3.5" />
                      Linked ATAX Capabilities ({selectedBurrow.linkedCapabilities.length})
                    </div>
                    {selectedBurrow.linkedCapabilities.length === 0 ? (
                      <p className="text-xs text-[var(--atax-theme-text-muted)]">
                        No ATAX Capabilities linked to this Burrow yet. Link a capability below so agents and workflows can invoke this deployed app directly.
                      </p>
                    ) : (
                      <div className="flex flex-wrap gap-2">
                        {selectedBurrow.linkedCapabilities.map((link) => (
                          <div
                            key={link.id}
                            className="border border-emerald-500/30 bg-emerald-500/10 px-2.5 py-1.5 rounded-xs flex items-center gap-2 text-xs font-mono"
                          >
                            <span className="text-emerald-200 font-semibold">{link.capabilityName || link.capabilitySlug}</span>
                            <span className="text-[10px] text-emerald-300/70">[{link.linkMode}]</span>
                            {link.endpointPath && (
                              <span className="text-[10px] text-[var(--atax-theme-text-muted)]">{link.endpointPath}</span>
                            )}
                            <button
                              type="button"
                              onClick={() => void handleUnlinkCapability(selectedBurrow.id, link.capabilityId)}
                              className="text-emerald-200/70 hover:text-rose-400 cursor-pointer"
                              title="Unlink Capability"
                            >
                              <X className="w-3 h-3" />
                            </button>
                          </div>
                        ))}
                      </div>
                    )}
                    <div className="flex flex-wrap items-center gap-2 mt-1">
                      <select
                        value={selectedCapId}
                        onChange={(e) => setSelectedCapId(e.target.value)}
                        className="flex-1 min-w-[160px] px-2 py-1.5 text-xs font-mono bg-[var(--atax-theme-canvas)] border border-[var(--atax-theme-node-border)] rounded-xs text-[var(--atax-theme-text)]"
                      >
                        {capabilities.length === 0 ? (
                          <option value="">No capabilities loaded</option>
                        ) : (
                          capabilities.map((c) => (
                            <option key={c.id} value={c.id}>
                              {c.name} ({c.slug})
                            </option>
                          ))
                        )}
                      </select>
                      <select
                        value={linkMode}
                        onChange={(e) => setLinkMode(e.target.value as TerraBurrowLinkMode)}
                        className="px-2 py-1.5 text-xs font-mono bg-[var(--atax-theme-canvas)] border border-[var(--atax-theme-node-border)] rounded-xs text-[var(--atax-theme-text)]"
                      >
                        {TERRA_BURROW_LINK_MODES.map((m) => (
                          <option key={m} value={m}>{m}</option>
                        ))}
                      </select>
                      <input
                        type="text"
                        value={endpointPath}
                        onChange={(e) => setEndpointPath(e.target.value)}
                        placeholder="/api/run (optional)"
                        className="w-36 px-2 py-1.5 text-xs font-mono bg-[var(--atax-theme-canvas)] border border-[var(--atax-theme-node-border)] rounded-xs text-[var(--atax-theme-text)]"
                      />
                      <button
                        type="button"
                        disabled={!selectedCapId}
                        onClick={() => void handleLinkCapability()}
                        className="px-3 py-1.5 text-xs font-mono uppercase bg-emerald-500 text-[#0A140F] font-semibold rounded-xs disabled:opacity-40 cursor-pointer"
                      >
                        Link Capability
                      </button>
                    </div>
                  </div>

                  {/* Terra Deployment Shards */}
                  <div className="flex flex-col gap-2 border-t border-[var(--atax-theme-node-border)] pt-3">
                    <div className="text-[10px] font-mono uppercase tracking-wider text-[var(--atax-theme-text-muted)]">
                      Terra Deployment Shards ({selectedBurrow.shards.length})
                    </div>
                    {selectedBurrow.shards.length > 0 && (
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                        {selectedBurrow.shards.map((shard) => (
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
                              </div>
                            </div>
                            <button
                              type="button"
                              onClick={() => void handleRemoveShard(shard.id)}
                              className="p-1 text-[var(--atax-theme-text-muted)] hover:text-rose-400 cursor-pointer"
                            >
                              <X className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        ))}
                      </div>
                    )}
                    <div className="flex flex-wrap items-center gap-2 mt-1">
                      <select
                        value={shardCategory}
                        onChange={(e) => setShardCategory(e.target.value as TerraShardCategory)}
                        className="px-2 py-1.5 text-xs font-mono bg-[var(--atax-theme-canvas)] border border-[var(--atax-theme-node-border)] rounded-xs text-[var(--atax-theme-text)]"
                      >
                        {TERRA_SHARD_CATEGORIES.map((c) => (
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
                      <button
                        type="button"
                        onClick={() =>
                          void handleAttachShard({
                            burrowId: selectedBurrow.id,
                            category: shardCategory,
                            provider: shardProvider,
                            label: shardLabel.trim() || undefined,
                          })
                        }
                        className="px-3 py-1.5 text-xs font-mono uppercase bg-[var(--atax-theme-accent)] text-[#140D0B] font-semibold rounded-xs cursor-pointer"
                      >
                        + Add Shard
                      </button>
                    </div>
                  </div>
                </>
              )}
            </>
          ) : (
            <div className="text-xs text-[var(--atax-theme-text-muted)] py-8 text-center">
              Select a Burrow tile or create a new Burrow to inspect its live UI, controls, shards, and linked Capabilities.
            </div>
          )}
        </div>
      </div>

      {/* Consolidated Deployment Accounts */}
      <section className="border border-[var(--atax-theme-node-border)] bg-[var(--atax-theme-canvas-panel)] rounded-sm p-4">
        <div className="flex items-center justify-between gap-2 mb-3">
          <div className="flex items-center gap-2">
            <Globe className="w-4 h-4 text-emerald-400" />
            <h2 className="font-display text-sm font-bold uppercase tracking-wider text-[var(--atax-theme-node-text)]">
              Consolidated Deployment Accounts
            </h2>
          </div>
          <span className="text-[10px] font-mono text-[var(--atax-theme-text-muted)]">
            Cloudflare, Vercel, Netlify, Render, Railway, Fly.io, Docker &amp; ATAX Remote
          </span>
        </div>
        {(overview?.accounts || []).length === 0 ? (
          <p className="text-xs text-[var(--atax-theme-text-muted)]">
            No Terra deployment accounts detected yet. Connect Cloudflare, Vercel, Render, Fly.io, or Docker in Settings.
          </p>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-2.5">
            {(overview?.accounts || []).map((acc) => (
              <div
                key={acc.id}
                className="border border-[var(--atax-theme-node-border)] bg-[var(--atax-theme-canvas)] p-3 rounded-xs flex items-center justify-between gap-2"
              >
                <div className="min-w-0">
                  <div className="text-xs font-semibold text-[var(--atax-theme-node-text)] truncate">{acc.alias}</div>
                  <div className="text-[10px] font-mono text-[var(--atax-theme-text-muted)] mt-0.5">
                    {acc.providerLabel} · {CATEGORY_LABELS[acc.category]}
                    {acc.supportsDualUse ? ' · Dual-use' : ''}
                  </div>
                </div>
                {selectedBurrow && (
                  <button
                    type="button"
                    onClick={() =>
                      void handleAttachShard({
                        burrowId: selectedBurrow.id,
                        category: acc.category,
                        provider: acc.terraProvider,
                        providerAccountId: acc.source === 'vault' ? acc.id.split(':')[0] : null,
                        remoteWorkerId: acc.remoteWorkerId || null,
                        label: `${acc.providerLabel} (${acc.alias})`,
                        quotaUsed: acc.quotaUsed ?? null,
                        quotaTotal: acc.quotaTotal ?? null,
                        quotaUnit: acc.quotaUnit ?? null,
                      })
                    }
                    className="px-2 py-1 text-[10px] font-mono uppercase border border-emerald-400/40 text-emerald-300 hover:bg-emerald-500/15 rounded-xs shrink-0 cursor-pointer"
                  >
                    + Burrow
                  </button>
                )}
              </div>
            ))}
          </div>
        )}
      </section>

      {/* Create Burrow Modal */}
      {showCreateModal && (
        <div className="fixed inset-0 z-50 bg-black/70 flex items-center justify-center p-4">
          <form
            onSubmit={handleCreateBurrow}
            className="w-full max-w-md border border-[var(--atax-theme-node-border)] bg-[var(--atax-theme-canvas-panel)] rounded-sm p-5 flex flex-col gap-3"
          >
            <div className="flex items-center justify-between">
              <h3 className="font-display text-sm font-bold uppercase tracking-wider text-[var(--atax-theme-node-text)]">
                New Terra Burrow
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
              placeholder="Burrow / Deployed App Name"
              className="px-3 py-2 text-xs font-mono bg-[var(--atax-theme-canvas)] border border-[var(--atax-theme-node-border)] rounded-xs text-[var(--atax-theme-text)]"
            />
            <input
              type="url"
              value={newAppUrl}
              onChange={(e) => setNewAppUrl(e.target.value)}
              placeholder="Live App URL (https://...)"
              className="px-3 py-2 text-xs font-mono bg-[var(--atax-theme-canvas)] border border-[var(--atax-theme-node-border)] rounded-xs text-[var(--atax-theme-text)]"
            />
            <input
              type="text"
              value={newRepoUrl}
              onChange={(e) => setNewRepoUrl(e.target.value)}
              placeholder="Core Repository URL (optional)"
              className="px-3 py-2 text-xs font-mono bg-[var(--atax-theme-canvas)] border border-[var(--atax-theme-node-border)] rounded-xs text-[var(--atax-theme-text)]"
            />
            <textarea
              rows={2}
              value={newDescription}
              onChange={(e) => setNewDescription(e.target.value)}
              placeholder="What this deployed app does"
              className="px-3 py-2 text-xs font-mono bg-[var(--atax-theme-canvas)] border border-[var(--atax-theme-node-border)] rounded-xs text-[var(--atax-theme-text)]"
            />
            <div className="flex flex-col gap-1.5">
              <span className="text-[10px] font-mono uppercase tracking-wider text-[var(--atax-theme-text-muted)]">
                Application Type
              </span>
              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  onClick={() => setNewUiEnabled(true)}
                  className={`px-2.5 py-2 text-xs font-mono rounded-xs border text-left cursor-pointer ${
                    newUiEnabled
                      ? 'border-emerald-400 bg-emerald-500/15 text-emerald-200'
                      : 'border-[var(--atax-theme-node-border)] bg-[var(--atax-theme-canvas)] text-[var(--atax-theme-text-muted)]'
                  }`}
                >
                  <div className="font-semibold">Frontend Web App</div>
                  <div className="text-[10px] opacity-80">Direct UI link + iframe</div>
                </button>
                <button
                  type="button"
                  onClick={() => setNewUiEnabled(false)}
                  className={`px-2.5 py-2 text-xs font-mono rounded-xs border text-left cursor-pointer ${
                    !newUiEnabled
                      ? 'border-sky-400 bg-sky-500/15 text-sky-200'
                      : 'border-[var(--atax-theme-node-border)] bg-[var(--atax-theme-canvas)] text-[var(--atax-theme-text-muted)]'
                  }`}
                >
                  <div className="font-semibold">Backend Service</div>
                  <div className="text-[10px] opacity-80">Interactive Shell / CLI</div>
                </button>
              </div>
            </div>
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
                Create Burrow
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
