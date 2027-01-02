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
import {
  ConstellationTileGrid,
  type ConstellationMenuGroup,
} from '../../ConstellationTileGrid';
import { shortConstellationLabel } from '../../../utils/constellationLayout';
import { BaseTransparentWidget } from '../../ui/BaseTransparentWidget';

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
  overlayTopOffsetPx?: number;
}

interface TerraTerminalEntry {
  id: string;
  command: string;
  output: string;
  stdout: string;
  stderr: string;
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

export function TerraView({ refreshTick = 0, onLoadingChange, overlayTopOffsetPx = 74 }: TerraViewProps) {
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
        return null;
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
      const rawOk = Boolean(res.ok && data.ok);
      const rawOutput = res.ok
        ? String(data.output ?? data.stdout ?? data.stderr ?? '')
        : String(data.error || data.stderr || `Command failed (HTTP ${res.status})`);
      const stdout = typeof data.stdout === 'string' ? data.stdout : rawOk ? rawOutput : '';
      const stderr = typeof data.stderr === 'string' ? data.stderr : rawOk ? '' : rawOutput;
      const entry: TerraTerminalEntry = {
        id: `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        command: cmd,
        output: rawOutput || '(no output)',
        stdout,
        stderr,
        ok: rawOk,
        exitCode: typeof data.exitCode === 'number' ? data.exitCode : rawOk ? 0 : 1,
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
      const errMsg = err instanceof Error ? err.message : 'Unable to execute Burrow command.';
      const entry: TerraTerminalEntry = {
        id: `${Date.now()}-err`,
        command: cmd,
        output: errMsg,
        stdout: '',
        stderr: errMsg,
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

  const renderBurrowOverlay = (burrow: TerraBurrowRecord) => (
    <div className="flex flex-col gap-3 text-xs font-mono">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-white/[0.1] pb-2.5">
        <div className="flex flex-wrap items-center gap-1.5">
          {burrow.uiEnabled && burrow.appUrl && (
            <button
              type="button"
              onClick={() => setInspectorTab('ui')}
              className={`px-2 py-1 text-[10px] uppercase rounded-xs border cursor-pointer ${
                inspectorTab === 'ui' ? 'border-emerald-400 text-emerald-200 bg-emerald-500/15' : 'border-white/15 text-white/60'
              }`}
            >
              Live App UI
            </button>
          )}
          <button
            type="button"
            data-testid="terra-shell-tab-btn"
            onClick={() => setInspectorTab('shell')}
            className={`px-2 py-1 text-[10px] uppercase rounded-xs border inline-flex items-center gap-1 cursor-pointer ${
              inspectorTab === 'shell' ? 'border-sky-400 text-sky-200 bg-sky-500/15' : 'border-white/15 text-white/60'
            }`}
          >
            <Terminal className="w-3 h-3" /> Shell / CLI
          </button>
          <button
            type="button"
            onClick={() => setInspectorTab('controls')}
            className={`px-2 py-1 text-[10px] uppercase rounded-xs border cursor-pointer ${
              inspectorTab === 'controls' ? 'border-emerald-400 text-emerald-200 bg-emerald-500/15' : 'border-white/15 text-white/60'
            }`}
          >
            Controls &amp; Links
          </button>
        </div>
        <button
          type="button"
          onClick={() => void handleDeleteBurrow(burrow.id)}
          className="p-1 text-rose-300 hover:bg-rose-500/15 rounded-xs cursor-pointer"
          title="Delete Burrow"
        >
          <Trash2 className="w-4 h-4" />
        </button>
      </div>

      {burrow.description && <p className="text-[11px] text-white/70">{burrow.description}</p>}
      {burrow.coreRepoUrl && (
        <div className="flex items-center gap-1.5 text-[10px] text-white/55">
          <GitBranch className="w-3 h-3 shrink-0" />
          {/^https?:\/\//i.test(burrow.coreRepoUrl) ? (
            <a
              href={burrow.coreRepoUrl}
              target="_blank"
              rel="noreferrer"
              className="truncate text-sky-300 hover:underline inline-flex items-center gap-1"
            >
              <span className="truncate">{burrow.coreRepoUrl}</span>
              <ExternalLink className="w-2.5 h-2.5 shrink-0" />
            </a>
          ) : (
            <span className="truncate">{burrow.coreRepoUrl}</span>
          )}
        </div>
      )}

      {inspectorTab === 'ui' && burrow.appUrl ? (
        <div className="flex flex-col gap-2">
          <div className="flex items-center justify-between text-[11px]">
            <span className="text-emerald-300 truncate">{burrow.appUrl}</span>
            <a href={burrow.appUrl} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-sky-300 hover:underline shrink-0">
              Open <ExternalLink className="w-3 h-3" />
            </a>
          </div>
          <iframe title={`${burrow.name} Live UI`} src={burrow.appUrl} className="w-full min-h-[340px] rounded-xs border border-white/15 bg-white" />
        </div>
      ) : inspectorTab === 'shell' ? (
        <div className="flex flex-col gap-2" data-testid="terra-burrow-terminal">
          <div className="flex flex-wrap gap-1">
            {['help', 'status', 'links', 'health', 'GET /', 'clear'].map((quickCmd) => (
              <button
                key={quickCmd}
                type="button"
                disabled={terminalRunning}
                onClick={() => void handleRunTerminalCommand(quickCmd)}
                className="px-2 py-0.5 text-[10px] border border-white/15 text-white/65 hover:text-sky-200 rounded-xs cursor-pointer"
              >
                {quickCmd}
              </button>
            ))}
          </div>
          <div className="bg-black/40 border border-white/10 rounded-xs p-2.5 text-[11px] text-slate-200 min-h-[190px] max-h-[300px] overflow-y-auto flex flex-col gap-2">
            {(terminalLogsByBurrow[burrow.id] || []).length === 0 ? (
              <div className="text-white/50">Connected to burrow@{burrow.slug}. Run help, status, links, health, or GET /.</div>
            ) : (
              (terminalLogsByBurrow[burrow.id] || []).map((entry) => (
                <div key={entry.id} className="border-b border-white/[0.06] pb-1.5 last:border-b-0">
                  <div className="flex items-center justify-between gap-2 text-sky-300">
                    <span className="break-all">$ {entry.command}</span>
                    <span className={`text-[10px] shrink-0 ${entry.ok ? 'text-emerald-300' : 'text-rose-300'}`}>
                      {entry.statusCode ? `HTTP ${entry.statusCode} · ` : ''}exit {entry.exitCode}
                      {entry.latencyMs > 0 ? ` · ${entry.latencyMs}ms` : ''}
                    </span>
                  </div>
                  {entry.stdout && (
                    <pre className="whitespace-pre-wrap break-words text-[10.5px] text-slate-200">{entry.stdout}</pre>
                  )}
                  {entry.stderr && (
                    <pre className="whitespace-pre-wrap break-words text-[10.5px] text-rose-300">{entry.stderr}</pre>
                  )}
                  {!entry.stdout && !entry.stderr && (
                    <pre className={`whitespace-pre-wrap break-words text-[10.5px] ${entry.ok ? 'text-slate-200' : 'text-rose-300'}`}>{entry.output}</pre>
                  )}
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
            className="flex items-center gap-2 border border-white/15 bg-black/30 rounded-xs px-2.5 py-1.5"
          >
            <span className="text-emerald-300 shrink-0">$</span>
            <input
              type="text"
              value={terminalInput}
              onChange={(e) => setTerminalInput(e.target.value)}
              onKeyDown={handleTerminalKeyDown}
              disabled={terminalRunning}
              placeholder="status | health | GET /"
              data-testid="terra-terminal-input"
              className="flex-1 bg-transparent text-xs text-white placeholder:text-white/35 focus:outline-none"
            />
            <button
              type="submit"
              disabled={terminalRunning || !terminalInput.trim()}
              data-testid="terra-terminal-run-btn"
              className="px-2 py-0.5 text-[10px] uppercase bg-sky-400 text-slate-950 font-semibold rounded-xs disabled:opacity-40 cursor-pointer"
            >
              Run
            </button>
          </form>
        </div>
      ) : (
        <div className="flex flex-col gap-3">
          <div
            data-testid="terra-access-endpoints"
            className="rounded-xs border border-white/10 bg-black/25 p-2.5 flex flex-col gap-1.5 text-[11px]"
          >
            <div className="text-[10px] uppercase tracking-wider text-sky-300">Access &amp; Endpoints</div>
            <div className="flex items-center justify-between gap-2">
              <span className="text-white/50 shrink-0">Frontend URL</span>
              {burrow.uiEnabled && burrow.appUrl && /^https?:\/\//i.test(burrow.appUrl) ? (
                <a
                  href={burrow.appUrl}
                  target="_blank"
                  rel="noreferrer"
                  className="text-emerald-300 hover:underline truncate inline-flex items-center gap-1"
                >
                  <span className="truncate">{burrow.appUrl}</span>
                  <ExternalLink className="w-3 h-3 shrink-0" />
                </a>
              ) : (
                <span className="text-white/40">{burrow.appUrl ? 'UI disabled' : 'None configured'}</span>
              )}
            </div>
            {burrow.appUrl && !burrow.uiEnabled && (
              <div className="flex items-center justify-between gap-2">
                <span className="text-white/50 shrink-0">Service Origin</span>
                <span className="text-white/80 truncate">{burrow.appUrl}</span>
              </div>
            )}
            <div className="flex items-center justify-between gap-2">
              <span className="text-white/50 shrink-0">Source Repo</span>
              {burrow.coreRepoUrl && /^https?:\/\//i.test(burrow.coreRepoUrl) ? (
                <a
                  href={burrow.coreRepoUrl}
                  target="_blank"
                  rel="noreferrer"
                  className="text-sky-300 hover:underline truncate inline-flex items-center gap-1"
                >
                  <span className="truncate">{burrow.coreRepoUrl}</span>
                  <ExternalLink className="w-3 h-3 shrink-0" />
                </a>
              ) : (
                <span className="text-white/40">{burrow.coreRepoUrl || 'None configured'}</span>
              )}
            </div>
            <div className="flex items-center justify-between gap-2">
              <span className="text-white/50 shrink-0">CLI Access</span>
              <button
                type="button"
                onClick={() => setInspectorTab('shell')}
                className="text-sky-300 hover:underline inline-flex items-center gap-1 cursor-pointer"
              >
                <Terminal className="w-3 h-3" /> Open Shell / CLI
              </button>
            </div>
            {burrow.linkedCapabilities.some((c) => Boolean(c.endpointPath)) && (
              <div className="border-t border-white/[0.08] pt-1.5 mt-0.5 flex flex-col gap-1">
                <span className="text-[10px] uppercase tracking-wider text-white/45">API Endpoints</span>
                {burrow.linkedCapabilities
                  .filter((c) => Boolean(c.endpointPath))
                  .map((c) => {
                    const resolved =
                      burrow.appUrl && /^https?:\/\//i.test(burrow.appUrl)
                        ? `${burrow.appUrl.replace(/\/+$/, '')}/${c.endpointPath.replace(/^\/+/, '')}`
                        : c.endpointPath;
                    return (
                      <div key={c.id} className="flex items-center justify-between gap-2 text-[10.5px]">
                        <span className="text-white/60 shrink-0">{c.capabilityName || c.capabilitySlug}</span>
                        <span className="text-emerald-200/90 truncate">{resolved}</span>
                      </div>
                    );
                  })}
              </div>
            )}
          </div>

          <div className="flex flex-col gap-1.5">
            <div className="text-[10px] uppercase tracking-wider text-white/55">Control Operations</div>
            <div className="flex flex-wrap gap-1.5">
            <button type="button" onClick={() => void handleBurrowAction(burrow.id, 'health_check')} className="px-2 py-1 text-[10px] uppercase border border-white/20 rounded-xs inline-flex items-center gap-1 cursor-pointer hover:border-emerald-400">
              <Activity className="w-3 h-3 text-emerald-300" /> Health
            </button>
            <button type="button" onClick={() => void handleBurrowAction(burrow.id, 'redeploy')} className="px-2 py-1 text-[10px] uppercase border border-white/20 rounded-xs inline-flex items-center gap-1 cursor-pointer hover:border-emerald-400">
              <RefreshCw className="w-3 h-3 text-emerald-300" /> Redeploy
            </button>
            <button type="button" onClick={() => void handleBurrowAction(burrow.id, 'restart')} className="px-2 py-1 text-[10px] uppercase border border-white/20 rounded-xs inline-flex items-center gap-1 cursor-pointer hover:border-emerald-400">
              <RotateCcw className="w-3 h-3 text-emerald-300" /> Restart
            </button>
            {burrow.status === 'paused' ? (
              <button type="button" onClick={() => void handleBurrowAction(burrow.id, 'resume')} className="px-2 py-1 text-[10px] uppercase border border-emerald-400/50 text-emerald-200 rounded-xs inline-flex items-center gap-1 cursor-pointer">
                <Play className="w-3 h-3" /> Resume
              </button>
            ) : (
              <button type="button" onClick={() => void handleBurrowAction(burrow.id, 'pause')} className="px-2 py-1 text-[10px] uppercase border border-white/20 rounded-xs inline-flex items-center gap-1 cursor-pointer hover:border-amber-400">
                <Pause className="w-3 h-3 text-amber-300" /> Pause
              </button>
            )}
            </div>
          </div>

          <div className="border-t border-white/[0.1] pt-2.5 flex flex-col gap-2">
            <div className="flex items-center gap-1 text-[10px] uppercase tracking-wider text-emerald-300">
              <Link2 className="w-3 h-3" /> Linked Capabilities ({burrow.linkedCapabilities.length})
            </div>
            {burrow.linkedCapabilities.length > 0 && (
              <div className="flex flex-wrap gap-1.5">
                {burrow.linkedCapabilities.map((link) => (
                  <span key={link.id} className="inline-flex items-center gap-1 text-[10px] text-emerald-200 border border-emerald-400/30 bg-emerald-500/10 px-1.5 py-0.5 rounded-xs">
                    {link.capabilityName || link.capabilitySlug} [{link.linkMode}]
                    <button type="button" onClick={() => void handleUnlinkCapability(burrow.id, link.capabilityId)} className="hover:text-rose-300 cursor-pointer">
                      <X className="w-2.5 h-2.5" />
                    </button>
                  </span>
                ))}
              </div>
            )}
            <div className="flex flex-wrap gap-1.5">
              <select value={selectedCapId} onChange={(e) => setSelectedCapId(e.target.value)} className="flex-1 min-w-[120px] px-2 py-1 text-[11px] bg-white/[0.06] border border-white/15 rounded-xs text-white">
                {capabilities.length === 0 ? <option value="">No capabilities</option> : capabilities.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
              </select>
              <select value={linkMode} onChange={(e) => setLinkMode(e.target.value as TerraBurrowLinkMode)} className="px-2 py-1 text-[11px] bg-white/[0.06] border border-white/15 rounded-xs text-white">
                {TERRA_BURROW_LINK_MODES.map((m) => <option key={m} value={m}>{m}</option>)}
              </select>
              <input type="text" value={endpointPath} onChange={(e) => setEndpointPath(e.target.value)} placeholder="/api/run" className="w-24 px-2 py-1 text-[11px] bg-white/[0.06] border border-white/15 rounded-xs text-white" />
              <button type="button" disabled={!selectedCapId} onClick={() => void handleLinkCapability()} className="px-2.5 py-1 text-[10px] uppercase bg-emerald-400 text-[#0A140F] font-semibold rounded-xs disabled:opacity-40 cursor-pointer">
                Link
              </button>
            </div>
          </div>

          <div className="border-t border-white/[0.1] pt-2.5 flex flex-col gap-2">
            <div className="text-[10px] uppercase tracking-wider text-white/55">Deployment Shards ({burrow.shards.length})</div>
            {burrow.shards.map((shard) => (
              <div key={shard.id} className="flex items-center justify-between gap-2 border-b border-white/[0.06] pb-1.5 text-[11px]">
                <span className="truncate text-white/85">{shard.label || shard.provider} · {CATEGORY_LABELS[shard.category]}</span>
                <button type="button" onClick={() => void handleRemoveShard(shard.id)} className="text-white/45 hover:text-rose-300 cursor-pointer">
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
            ))}
            <div className="flex flex-wrap gap-1.5 pt-1">
              <select value={shardCategory} onChange={(e) => setShardCategory(e.target.value as TerraShardCategory)} className="px-2 py-1 text-[11px] bg-white/[0.06] border border-white/15 rounded-xs text-white">
                {TERRA_SHARD_CATEGORIES.map((c) => <option key={c} value={c}>{CATEGORY_LABELS[c]}</option>)}
              </select>
              <select value={shardProvider} onChange={(e) => setShardProvider(e.target.value)} className="px-2 py-1 text-[11px] bg-white/[0.06] border border-white/15 rounded-xs text-white">
                {categoryProviders.map((p) => <option key={p.id} value={p.id}>{p.label}</option>)}
              </select>
              <input type="text" value={shardLabel} onChange={(e) => setShardLabel(e.target.value)} placeholder="Label" className="flex-1 min-w-[90px] px-2 py-1 text-[11px] bg-white/[0.06] border border-white/15 rounded-xs text-white" />
              <button
                type="button"
                onClick={() => void handleAttachShard({ burrowId: burrow.id, category: shardCategory, provider: shardProvider, label: shardLabel.trim() || undefined })}
                className="px-2.5 py-1 text-[10px] uppercase bg-[var(--atax-theme-accent)] text-[#140D0B] font-semibold rounded-xs cursor-pointer"
              >
                + Shard
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );

  const floatingNotices = (
    <div className="flex flex-col gap-2 w-full">
      <BaseTransparentWidget variant="notice" className="px-3 py-2 flex flex-wrap items-center gap-2 text-[10px] font-mono">
        <span className="text-emerald-300 font-semibold">{summary?.burrowCount ?? 0} Burrows</span>
        <span className="text-white/35">·</span>
        <span className="text-white/80">{summary?.activeShards ?? 0} Shards</span>
        <span className="text-white/35">·</span>
        <span className="text-white/75">{summary?.linkedCapabilityCount ?? 0} Linked Caps</span>
        <span className="text-white/35">·</span>
        <span className="text-white/60">{summary?.availableAccountCount ?? 0} Accounts</span>
      </BaseTransparentWidget>
      {error && (
        <BaseTransparentWidget variant="notice" role="alert" className="px-3 py-2 text-[11px] font-mono text-rose-200">
          {error}
        </BaseTransparentWidget>
      )}
    </div>
  );

  return (
    <div className="relative h-full w-full" data-testid="terra-view">
      <ConstellationTileGrid
        fullScreen
        overlayTopOffsetPx={overlayTopOffsetPx}
        groups={[
          {
            id: 'terra-burrows',
            label: 'Deployed App Burrows',
            subtitle: 'Live frontend & backend app nodes',
            motif: 'cluster',
            tone: 'primary',
            onAdd: () => setShowCreateModal(true),
            addLabel: 'New Burrow',
            items: (overview?.burrows || []).map((burrow) => {
              const active = burrow.id === selectedBurrowId;
              const isFrontend = Boolean(burrow.uiEnabled && burrow.appUrl);
              return {
                id: burrow.id,
                title: burrow.name,
                shortLabel: shortConstellationLabel(burrow.name, 14),
                subtitle: burrow.uiEnabled ? 'Frontend UI' : 'Backend CLI',
                description: burrow.appUrl || burrow.description || `${burrow.usage.activeShards} shards · ${burrow.linkedCapabilities.length} capabilities`,
                statusLabel: burrow.status,
                meta: `${burrow.usage.activeShards} shards · ${burrow.linkedCapabilities.length} caps`,
                selected: active,
                icon: isFrontend ? <Globe className="w-5 h-5" aria-hidden="true" /> : <Mountain className="w-5 h-5" aria-hidden="true" />,
                ariaLabel: `Terra Burrow ${burrow.name}`,
                dataAttributes: { 'data-testid': `terra-burrow-tile-${burrow.slug}` },
                overlaySubtitle: `${burrow.status} · ${burrow.healthStatus}`,
                overlayWidthClass: 'w-[min(560px,calc(100vw-48px))]',
                overlayContent: renderBurrowOverlay(burrow),
                onClick: () => handleSelectBurrow(burrow),
                onDoubleClick: () => handleSelectBurrow(burrow),
              };
            }),
          },
          {
            id: 'terra-accounts',
            label: 'Deployment Accounts',
            subtitle: 'Cloudflare, Vercel, Netlify, Render, Railway, Fly.io, Docker & Remote',
            motif: 'orbit',
            tone: 'secondary',
            items: (overview?.accounts || []).map((acc) => ({
              id: `terra-acc-${acc.id}`,
              title: acc.alias,
              shortLabel: shortConstellationLabel(acc.alias, 14),
              subtitle: `${acc.providerLabel} · ${CATEGORY_LABELS[acc.category]}`,
              description: acc.supportsDualUse ? 'Dual-use deployment & compute account.' : `${acc.providerLabel} ${CATEGORY_LABELS[acc.category]} account.`,
              meta: acc.source === 'remote_worker' ? 'ATAX Remote' : 'Vault account',
              icon: <Globe className="w-5 h-5" aria-hidden="true" />,
              ariaLabel: `Terra deployment account ${acc.alias}`,
              overlayContent: selectedBurrow ? (
                <button
                  type="button"
                  onClick={() => void handleAttachShard({
                    burrowId: selectedBurrow.id,
                    category: acc.category,
                    provider: acc.terraProvider,
                    providerAccountId: acc.source === 'vault' ? acc.id.split(':')[0] : null,
                    remoteWorkerId: acc.remoteWorkerId || null,
                    label: `${acc.providerLabel} (${acc.alias})`,
                    quotaUsed: acc.quotaUsed ?? null,
                    quotaTotal: acc.quotaTotal ?? null,
                    quotaUnit: acc.quotaUnit ?? null,
                  })}
                  className="w-full rounded-xs border border-emerald-400/40 bg-emerald-500/15 px-3 py-2 text-xs font-mono uppercase text-emerald-100 hover:bg-emerald-500/25 cursor-pointer"
                >
                  + Attach to {selectedBurrow.name}
                </button>
              ) : (
                <p className="text-xs font-mono text-white/60">Select a Burrow first to attach this deployment account.</p>
              ),
            })),
          },
        ] as ConstellationMenuGroup[]}
        ariaLabel="Terra Constellation Menu"
        canvasTitle="Terra"
        canvasSubtitle="Click to center · Double-click for live UI, shell & controls"
        canvasTestId="terra-constellation-canvas"
        selectedItemId={selectedBurrowId}
        onSelectItem={setSelectedBurrowId}
        floatingNotices={floatingNotices}
        headerActions={
          <div className="flex items-center gap-3">
            <button type="button" onClick={() => void loadAll()} className="inline-flex items-center gap-1 text-[11px] font-sans uppercase tracking-[0.08em] text-white/65 hover:text-white cursor-pointer">
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} /> Refresh
            </button>
            <button type="button" onClick={() => setShowCreateModal(true)} data-testid="terra-create-burrow-btn" className="inline-flex items-center gap-1 text-[11px] font-sans uppercase tracking-[0.08em] text-emerald-300 hover:text-emerald-200 cursor-pointer">
              <Plus className="w-3.5 h-3.5" /> New Burrow
            </button>
          </div>
        }
        onAdd={() => setShowCreateModal(true)}
        addLabel="New Burrow"
        emptyText="No Burrows or deployment accounts yet. Double-click empty sky or click + to deploy a Burrow."
      />

      {showCreateModal && (
        <div className="fixed inset-0 z-50 bg-black/50 backdrop-blur-[2px] flex items-center justify-center p-4">
          <BaseTransparentWidget as="form" variant="overlay" onSubmit={handleCreateBurrow} className="w-full max-w-md p-5 flex flex-col gap-3">
            <div className="flex items-center justify-between">
              <h3 className="font-display text-sm font-bold uppercase tracking-wider text-white">New Terra Burrow</h3>
              <button type="button" onClick={() => setShowCreateModal(false)} className="text-white/60 hover:text-white cursor-pointer">
                <X className="w-4 h-4" />
              </button>
            </div>
            <input type="text" required value={newName} onChange={(e) => setNewName(e.target.value)} placeholder="Burrow / Deployed App Name" className="px-3 py-2 text-xs font-mono bg-white/[0.06] border border-white/15 rounded-xs text-white" />
            <input type="url" value={newAppUrl} onChange={(e) => setNewAppUrl(e.target.value)} placeholder="Live App URL (https://...)" className="px-3 py-2 text-xs font-mono bg-white/[0.06] border border-white/15 rounded-xs text-white" />
            <input type="text" value={newRepoUrl} onChange={(e) => setNewRepoUrl(e.target.value)} placeholder="Core Repository URL (optional)" className="px-3 py-2 text-xs font-mono bg-white/[0.06] border border-white/15 rounded-xs text-white" />
            <textarea rows={2} value={newDescription} onChange={(e) => setNewDescription(e.target.value)} placeholder="What this deployed app does" className="px-3 py-2 text-xs font-mono bg-white/[0.06] border border-white/15 rounded-xs text-white" />
            <div className="grid grid-cols-2 gap-2 text-xs font-mono">
              <button type="button" onClick={() => setNewUiEnabled(true)} className={`px-2.5 py-2 rounded-xs border text-left cursor-pointer ${newUiEnabled ? 'border-emerald-400 bg-emerald-500/15 text-emerald-200' : 'border-white/15 text-white/60'}`}>
                Frontend Web App
              </button>
              <button type="button" onClick={() => setNewUiEnabled(false)} className={`px-2.5 py-2 rounded-xs border text-left cursor-pointer ${!newUiEnabled ? 'border-sky-400 bg-sky-500/15 text-sky-200' : 'border-white/15 text-white/60'}`}>
                Backend Service
              </button>
            </div>
            <div className="flex justify-end gap-2 mt-1">
              <button type="button" onClick={() => setShowCreateModal(false)} className="px-3 py-1.5 text-xs font-mono uppercase border border-white/15 text-white/75 rounded-xs cursor-pointer">Cancel</button>
              <button type="submit" className="px-3 py-1.5 text-xs font-mono uppercase bg-[var(--atax-theme-accent)] text-[#140D0B] font-semibold rounded-xs cursor-pointer">Create Burrow</button>
            </div>
          </BaseTransparentWidget>
        </div>
      )}
    </div>
  );
}
