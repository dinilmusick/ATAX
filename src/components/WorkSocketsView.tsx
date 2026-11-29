import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  Clock3,
  Cpu,
  Database,
  GitBranch,
  Loader2,
  RefreshCw,
  Search,
  Shield,
  Workflow,
  X,
} from 'lucide-react';
import type {
  WorkSocketSubstrateResponse,
  WorkSocketSuitabilityResponse,
  WorkSocketTaskRecord,
} from '../types/substrate';
import { DndTileGrid, SortableTile } from './DndTileGrid';

interface WorkSocketsViewProps {
  refreshTick?: number;
  onLoadingChange?: (loading: boolean) => void;
}

function formatWhen(value: string | null): string {
  if (!value) return '—';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return date.toLocaleString();
}

function formatTokens(value: number): string {
  if (value >= 1_000_000) return `${(value / 1_000_000).toFixed(1)}m`;
  if (value >= 1_000) return `${(value / 1_000).toFixed(1)}k`;
  return String(value);
}

function stateTileStyle(status: string): {
  card: string;
  label: string;
  swatch: string;
  display: string;
} {
  switch (status.toLowerCase()) {
    case 'running':
      return {
        card: 'border-[#2EAD68]/80 bg-[#113321] text-[#E8FBF0] hover:bg-[#16422B] hover:border-[#4ADE80]',
        label: 'text-[#6EE7A8]',
        swatch: 'bg-[#2EAD68]',
        display: 'Running',
      };
    case 'waiting':
      return {
        card: 'border-[#D99126]/75 bg-[#33230D] text-[#FEF3DC] hover:bg-[#422D11] hover:border-[#FBBF24]',
        label: 'text-[#FCD34D]',
        swatch: 'bg-[#D99126]',
        display: 'Waiting',
      };
    case 'queued':
      return {
        card: 'border-[#64748B]/75 bg-[#1B2230] text-[#E8EEF7] hover:bg-[#232D3F] hover:border-[#94A3B8]',
        label: 'text-[#CBD5E1]',
        swatch: 'bg-[#64748B]',
        display: 'Queued',
      };
    case 'completed':
      return {
        card: 'border-[#3B82F6]/75 bg-[#10283D] text-[#E6F1FE] hover:bg-[#153450] hover:border-[#60A5FA]',
        label: 'text-[#93C5FD]',
        swatch: 'bg-[#3B82F6]',
        display: 'Completed',
      };
    case 'blocked':
      return {
        card: 'border-[#EA580C]/80 bg-[#381C0E] text-[#FFEDE3] hover:bg-[#472412] hover:border-[#FB923C]',
        label: 'text-[#FDBA74]',
        swatch: 'bg-[#EA580C]',
        display: 'Blocked',
      };
    case 'failed':
    case 'abandoned':
    case 'cancelled':
      return {
        card: 'border-[#DC2626]/80 bg-[#3B1316] text-[#FEE8E8] hover:bg-[#4B181C] hover:border-[#F87171]',
        label: 'text-[#FCA5A5]',
        swatch: 'bg-[#DC2626]',
        display: status.charAt(0).toUpperCase() + status.slice(1),
      };
    default:
      return {
        card: 'border-[#5A4439] bg-[#211714] text-[#F2EBE1] hover:bg-[#2B1E1A] hover:border-[#8C7263]',
        label: 'text-[#CBBFB2]',
        swatch: 'bg-[#7C695D]',
        display: status || 'Unknown',
      };
  }
}

const STATE_LEGEND = [
  { status: 'running', label: 'Running' },
  { status: 'waiting', label: 'Waiting' },
  { status: 'queued', label: 'Queued' },
  { status: 'completed', label: 'Completed' },
  { status: 'blocked', label: 'Blocked' },
  { status: 'failed', label: 'Failed' },
] as const;

function leaseLabel(task: WorkSocketTaskRecord): string {
  const state = task.occupancy.leaseState;
  if (state === 'lease_valid') return 'Lease active';
  if (state === 'lease_expired') return 'Lease expired';
  if (state === 'no_claim') return 'Unclaimed';
  return 'Lease unknown';
}

function BudgetMeter({ task }: { task: WorkSocketTaskRecord }) {
  if (!task.budget) {
    return <span className="text-[11px] text-[#806E62] font-mono">No socket budget</span>;
  }
  const used = task.budget.inputUsed + task.budget.outputUsed;
  const ratio = task.budget.maxTotal > 0
    ? Math.min(100, Math.round((used / task.budget.maxTotal) * 100))
    : 0;
  return (
    <div className="min-w-[155px] space-y-1.5">
      <div className="flex items-center justify-between gap-3 text-[10px] font-mono text-[#CBBFB2] tabular-nums">
        <span>{formatTokens(used)} / {formatTokens(task.budget.maxTotal)} tokens</span>
        <span>{ratio}%</span>
      </div>
      <div className="h-1.5 bg-[#120C0A] border border-[#4A362D] overflow-hidden">
        <div
          className={`h-full ${ratio >= 90 ? 'bg-[#C83214]' : ratio >= 75 ? 'bg-[#E09F3E]' : 'bg-[#6CC48E]'}`}
          style={{ width: `${ratio}%` }}
        />
      </div>
      <div className="flex justify-between text-[9px] text-[#89776B] font-mono tabular-nums">
        <span>in {formatTokens(task.budget.inputUsed)} / {formatTokens(task.budget.maxInput)}</span>
        <span>out {formatTokens(task.budget.outputUsed)} / {formatTokens(task.budget.maxOutput)}</span>
      </div>
    </div>
  );
}

function TaskDetails({ task }: { task: WorkSocketTaskRecord }) {
  const passed = task.predicates.filter((p) => p.passed).length;
  const failed = task.predicates.length - passed;
  return (
    <div className="space-y-4">
      <section className="border border-[#382821] bg-[#170F0D] p-3.5 rounded-sm space-y-2">
        <h4 className="text-[10px] font-mono uppercase tracking-wider text-[#DF6B3B]">Task authority &amp; hierarchy</h4>
        <div className="text-[11px] text-[#CBBFB2] space-y-1.5">
          <div>Task ID: <span className="font-mono text-[#F7F3EC] [overflow-wrap:anywhere]">{task.id}</span></div>
          <div>Parent: <span className="font-mono text-[#F7F3EC] [overflow-wrap:anywhere]">{task.parentTaskId || 'Root task'}</span></div>
          <div>Goal: <span className="font-mono text-[#F7F3EC] [overflow-wrap:anywhere]">{task.goalKey || task.goalName || task.goalId || '—'}</span></div>
          <div>System: <span className="font-mono text-[#F7F3EC]">{task.systemKey || '—'}</span></div>
          <div>
            Required capabilities:{' '}
            <span className="font-mono text-[#F7F3EC]">
              {task.requiredCapabilities.length ? task.requiredCapabilities.join(' · ') : 'none declared'}
            </span>
          </div>
          <div>
            Socket authority:{' '}
            <span className="font-mono text-[#F7F3EC]">
              {task.authority?.allowedSocketCapabilities.length
                ? task.authority.allowedSocketCapabilities.join(' · ')
                : 'not provisioned'}
            </span>
          </div>
          <div>
            Tool scopes:{' '}
            <span className="font-mono text-[#F7F3EC] [overflow-wrap:anywhere]">
              {task.authority?.allowedToolScopes.length
                ? task.authority.allowedToolScopes.join(' · ')
                : 'not provisioned'}
            </span>
          </div>
          <div>
            Repository scope:{' '}
            <span className="font-mono text-[#F7F3EC] [overflow-wrap:anywhere]">
              {task.authority?.repositoryScope.length
                ? task.authority.repositoryScope.join(' · ')
                : 'none declared'}
            </span>
          </div>
          <div>
            Resource ceiling:{' '}
            <span className="font-mono text-[#F7F3EC] [overflow-wrap:anywhere]">
              {task.authority ? JSON.stringify(task.authority.resourceScope) : 'not provisioned'}
            </span>
          </div>
          <div>Authority version: <span className="font-mono text-[#F7F3EC]">{task.authority?.authorityVersion ?? '—'}</span></div>
        </div>
      </section>

      <section className="border border-[#382821] bg-[#170F0D] p-3.5 rounded-sm space-y-2">
        <h4 className="text-[10px] font-mono uppercase tracking-wider text-[#DF6B3B]">Predicate evidence</h4>
        <div className="flex items-center gap-2 text-[11px] font-mono tabular-nums">
          <span className="text-[#9BE2B2]">{passed} passed</span>
          <span className="text-[#89776B]">·</span>
          <span className={failed > 0 ? 'text-[#F2A28F]' : 'text-[#B9AA9D]'}>{failed} failed/pending</span>
          <span className="text-[#89776B]">·</span>
          <span className="text-[#CBBFB2]">{task.predicates.length} receipts</span>
        </div>
        {task.predicates.length === 0 ? (
          <p className="text-[11px] text-[#806E62]">No predicate receipts recorded.</p>
        ) : (
          <div className="space-y-1.5 max-h-40 overflow-y-auto pr-1">
            {task.predicates.map((predicate, index) => (
              <div key={`${predicate.checkpointIndex}-${predicate.predicateKey}-${index}`} className="flex items-center justify-between gap-2 text-[10px] font-mono">
                <span className="text-[#CBBFB2] truncate">
                  #{predicate.checkpointIndex} {predicate.predicateKey}@{predicate.predicateVersion}
                </span>
                <span className={predicate.passed ? 'text-[#9BE2B2]' : 'text-[#F2A28F]'}>
                  {predicate.passed ? 'PASS' : 'NOT PASS'}
                </span>
                <span className="text-[#89776B] tabular-nums">{predicate.evidenceCount} evidence</span>
              </div>
            ))}
          </div>
        )}
      </section>

      <section className="border border-[#382821] bg-[#170F0D] p-3.5 rounded-sm space-y-2">
        <h4 className="text-[10px] font-mono uppercase tracking-wider text-[#DF6B3B]">Recent audit events</h4>
        {task.events.length === 0 ? (
          <p className="text-[11px] text-[#806E62]">No task events available.</p>
        ) : (
          <div className="space-y-2 max-h-44 overflow-y-auto pr-1">
            {task.events.map((event, index) => (
              <div key={`${event.eventType}-${event.occurredAt}-${index}`} className="border border-[#2E211C] bg-[#140D0B] p-2 rounded-sm">
                <div className="flex items-center justify-between gap-2 text-[10px] font-mono">
                  <span className="text-[#DFE4D8]">{event.eventType}</span>
                  <span className="text-[#89776B]">{formatWhen(event.occurredAt)}</span>
                </div>
                <p className="text-[10px] text-[#A99688] break-words mt-0.5">{event.message}</p>
                {event.actorLabel && <p className="text-[9px] text-[#806E62] font-mono mt-0.5">actor {event.actorLabel}</p>}
              </div>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}

async function readJsonResponse<T>(response: Response, fallbackLabel: string): Promise<T & { error?: string }> {
  const text = await response.text();
  try {
    return JSON.parse(text) as T & { error?: string };
  } catch {
    throw new Error(`${fallbackLabel} returned non-JSON response (HTTP ${response.status}).`);
  }
}

export function WorkSocketsView({ refreshTick = 0, onLoadingChange }: WorkSocketsViewProps) {
  const [snapshot, setSnapshot] = useState<WorkSocketSubstrateResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [statusFilter, setStatusFilter] = useState('all');
  const [query, setQuery] = useState('');
  const [selectedTileId, setSelectedTileId] = useState<string | null>(null);
  const [tileOrder, setTileOrder] = useState<string[]>([]);
  const [inspectedTaskId, setInspectedTaskId] = useState<string | null>(null);
  const [suitabilityTaskId, setSuitabilityTaskId] = useState<string | null>(null);
  const [suitability, setSuitability] = useState<WorkSocketSuitabilityResponse | null>(null);
  const [suitabilityLoading, setSuitabilityLoading] = useState(false);
  const [suitabilityError, setSuitabilityError] = useState<string | null>(null);

  const fetchWorkSockets = useCallback(async (signal?: AbortSignal) => {
    setLoading(true);
    onLoadingChange?.(true);
    setError(null);
    try {
      const response = await fetch('/api/substrate/worksockets', { signal });
      const payload = await readJsonResponse<WorkSocketSubstrateResponse>(response, 'WorkSocket query');
      if (!response.ok) throw new Error(payload.error || `WorkSocket query failed (HTTP ${response.status})`);
      setSnapshot({
        tasks: Array.isArray(payload.tasks) ? payload.tasks : [],
        workers: Array.isArray(payload.workers) ? payload.workers : [],
        fetchedAt: payload.fetchedAt || new Date().toISOString(),
      });
    } catch (err) {
      if ((err as { name?: string })?.name === 'AbortError') return;
      setError(err instanceof Error ? err.message : 'Unable to load canonical WorkSocket state.');
    } finally {
      if (!signal?.aborted) {
        setLoading(false);
        onLoadingChange?.(false);
      }
    }
  }, [onLoadingChange]);

  useEffect(() => {
    const controller = new AbortController();
    void fetchWorkSockets(controller.signal);
    return () => controller.abort();
  }, [fetchWorkSockets, refreshTick]);

  useEffect(() => {
    if (!inspectedTaskId) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setInspectedTaskId(null);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [inspectedTaskId]);

  const fetchSuitability = useCallback(async (taskId: string) => {
    setSuitabilityTaskId(taskId);
    setSuitability(null);
    setSuitabilityError(null);
    setSuitabilityLoading(true);
    try {
      const response = await fetch(`/api/substrate/worksockets/${encodeURIComponent(taskId)}/suitability`);
      const payload = await readJsonResponse<WorkSocketSuitabilityResponse>(response, 'Suitability evaluation');
      if (!response.ok) {
        throw new Error(payload.error || `Suitability evaluation failed (HTTP ${response.status})`);
      }
      setSuitability(payload);
    } catch (err) {
      setSuitabilityError(err instanceof Error ? err.message : 'Unable to evaluate worker suitability.');
    } finally {
      setSuitabilityLoading(false);
    }
  }, []);

  const tasks = snapshot?.tasks || [];
  const workers = snapshot?.workers || [];
  const activeCount = tasks.filter((task) => task.status === 'running').length;
  const waitingCount = tasks.filter((task) => task.status === 'waiting').length;
  const pendingVerification = tasks.filter((task) => task.status === 'completed' && task.verificationStatus === 'pending').length;
  const activeLeases = tasks.filter((task) => task.occupancy.leaseState === 'lease_valid').length;

  const filteredTasks = useMemo(() => {
    const needle = query.trim().toLowerCase();
    const matches = tasks.filter((task) => {
      const statusMatch = statusFilter === 'all' || task.status === statusFilter;
      const searchMatch = !needle || [
        task.name, task.taskKey, task.goalKey, task.goalName, task.systemKey,
        task.id, task.parentTaskId, task.occupancy.agentDisplayLabel,
      ].filter(Boolean).join(' ').toLowerCase().includes(needle);
      return statusMatch && searchMatch;
    });
    if (tileOrder.length === 0) return matches;
    const rank = new Map<string, number>();
    tileOrder.forEach((id, index) => rank.set(id, index));
    return [...matches].sort((a, b) => {
      const ra = rank.get(a.id);
      const rb = rank.get(b.id);
      if (ra !== undefined && rb !== undefined) return ra - rb;
      if (ra !== undefined) return -1;
      if (rb !== undefined) return 1;
      return 0;
    });
  }, [tasks, statusFilter, query, tileOrder]);

  const handleReorderTiles = useCallback((reorderedVisibleIds: string[]) => {
    setTileOrder((prev) => {
      const base = prev.length > 0 ? prev : tasks.map((t) => t.id);
      const visibleSet = new Set(reorderedVisibleIds);
      const next: string[] = [];
      let queueIdx = 0;
      for (const id of base) {
        if (visibleSet.has(id)) {
          next.push(reorderedVisibleIds[queueIdx++]);
        } else {
          next.push(id);
        }
      }
      while (queueIdx < reorderedVisibleIds.length) {
        const extra = reorderedVisibleIds[queueIdx++];
        if (!next.includes(extra)) next.push(extra);
      }
      return next;
    });
  }, [tasks]);

  const inspectedTask = useMemo(
    () => (inspectedTaskId ? tasks.find((task) => task.id === inspectedTaskId) || null : null),
    [inspectedTaskId, tasks]
  );

  const totalBudgetUsed = tasks.reduce((sum, task) => task.budget
    ? sum + task.budget.inputUsed + task.budget.outputUsed
    : sum, 0);

  const openTaskDetails = (taskId: string) => {
    setSelectedTileId(taskId);
    setInspectedTaskId(taskId);
    if (suitabilityTaskId !== taskId) {
      setSuitability(null);
      setSuitabilityError(null);
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col xl:flex-row xl:items-end justify-between gap-4 border-b border-[#382821] pb-5">
        <div>
          <div className="flex items-center gap-2 text-[10px] uppercase tracking-[0.18em] font-mono text-[#DF6B3B]">
            <Activity className="w-3.5 h-3.5" /> Runtime &amp; ledger
          </div>
          <h2 className="font-display text-2xl font-bold tracking-tight text-[#F7F3EC] mt-1">WorkSocket Operations</h2>
          <p className="text-sm text-[#B9AA9D] mt-1">
            Color-coded task socket tiles across all execution states. Double-click any tile to inspect full socket details.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <div className="relative">
            <Search className="w-4 h-4 text-[#8C7263] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="search"
              aria-label="Search WorkSockets"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="Search task, goal, actor..."
              className="w-64 bg-[#1D1411] border border-[#4A362D] text-sm text-[#F2EBE1] placeholder-[#7C695D] pl-9 pr-3 py-2 rounded-sm focus:outline-none focus:border-[#C83214]"
            />
          </div>
          <select
            aria-label="Filter WorkSockets by status"
            value={statusFilter}
            onChange={(event) => setStatusFilter(event.target.value)}
            className="bg-[#1D1411] border border-[#4A362D] text-sm text-[#F2EBE1] px-3 py-2 rounded-sm focus:outline-none focus:border-[#C83214]"
          >
            <option value="all">All states</option>
            <option value="running">Running</option>
            <option value="waiting">Waiting / atomized</option>
            <option value="queued">Queued</option>
            <option value="completed">Completed</option>
            <option value="blocked">Blocked</option>
            <option value="failed">Failed</option>
          </select>
          <button
            type="button"
            onClick={() => void fetchWorkSockets()}
            className="inline-flex items-center gap-2 border border-[#684331] bg-[#241814] hover:bg-[#332019] text-[#F7F3EC] px-3 py-2 text-xs font-mono rounded-sm whitespace-nowrap shrink-0"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} /> Refresh
          </button>
        </div>
      </div>

      {error && (
        <div role="alert" className="border border-[#C83214] bg-[#241310] px-4 py-3 flex items-start gap-2 text-xs text-[#F7F3EC]">
          <AlertTriangle className="w-4 h-4 text-[#E04819] shrink-0" />
          <span className="font-mono break-words">{error}</span>
        </div>
      )}

      <div className="grid grid-cols-2 xl:grid-cols-5 gap-3">
        {[
          { label: 'Sockets tracked', value: tasks.length, icon: Workflow },
          { label: 'Running', value: activeCount, icon: Activity },
          { label: 'Valid leases', value: activeLeases, icon: Clock3 },
          { label: 'Awaiting atomization', value: waitingCount, icon: GitBranch },
          { label: 'Evidence verification', value: pendingVerification, icon: Shield },
        ].map((metric) => (
          <div key={metric.label} className="border border-[#3B2A23] bg-[#1B120F] px-4 py-3 rounded-sm">
            <div className="flex items-center justify-between gap-2 text-[10px] font-mono uppercase tracking-wider text-[#A89688]">
              <span>{metric.label}</span>
              <metric.icon className="w-3.5 h-3.5 text-[#DF6B3B]" />
            </div>
            <div className="font-display text-2xl font-bold text-[#F7F3EC] mt-1 tabular-nums">{metric.value}</div>
          </div>
        ))}
      </div>

      <div className="grid grid-cols-1 xl:grid-cols-[minmax(0,1fr)_320px] gap-4">
        <section className="border border-[#3B2A23] bg-[#1B120F] rounded-sm overflow-hidden">
          <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3 px-4 py-3 border-b border-[#382821]">
            <div>
              <h3 className="font-display font-semibold text-[#F7F3EC]">Task sockets</h3>
              <p className="text-[10px] text-[#89776B] font-mono mt-0.5 tabular-nums">
                {filteredTasks.length} tiles shown · {formatTokens(totalBudgetUsed)} tokens used · Double-click a tile for details
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-1.5" aria-label="Socket state color legend">
              {STATE_LEGEND.map((item) => {
                const style = stateTileStyle(item.status);
                const active = statusFilter === item.status;
                return (
                  <button
                    key={item.status}
                    type="button"
                    onClick={() => setStatusFilter(active ? 'all' : item.status)}
                    aria-pressed={active}
                    className={`inline-flex items-center gap-1.5 px-2 py-1 text-[10px] font-mono rounded-sm border transition-colors whitespace-nowrap shrink-0 ${
                      active
                        ? 'border-[#DF6B3B] bg-[#2B1B15] text-[#F7F3EC]'
                        : 'border-[#382821] bg-[#150E0C] text-[#CBBFB2] hover:border-[#684331]'
                    }`}
                  >
                    <span className={`w-2.5 h-2.5 rounded-[2px] ${style.swatch}`} aria-hidden="true" />
                    {item.label}
                  </button>
                );
              })}
              {loading && <Loader2 className="w-4 h-4 text-[#DF6B3B] animate-spin ml-1" />}
            </div>
          </div>

          {loading && tasks.length === 0 ? (
            <div className="p-10 flex justify-center items-center gap-3 text-xs font-mono text-[#B9AA9D]">
              <Loader2 className="w-4 h-4 animate-spin" /> Reading canonical Supabase socket state…
            </div>
          ) : filteredTasks.length === 0 ? (
            <div className="p-10 text-center text-xs text-[#89776B]">
              No WorkSocket tasks match this view. Empty registry/queue states are shown as such; no worker data is synthesized.
            </div>
          ) : (
            <DndTileGrid
              items={filteredTasks}
              onReorder={handleReorderTiles}
              ariaLabel="WorkSocket state tiles"
              renderTile={(task) => {
                const tile = stateTileStyle(task.status);
                const isSelected = selectedTileId === task.id;
                const isInspected = inspectedTaskId === task.id;
                return (
                  <SortableTile
                    key={task.id}
                    id={task.id}
                    dataAttributes={{
                      'data-socket-tile': task.id,
                      'data-socket-status': task.status,
                    }}
                    onClick={() => setSelectedTileId(task.id)}
                    onDoubleClick={() => openTaskDetails(task.id)}
                    title={`${task.name} (${tile.display}) — Double-click to inspect details`}
                    ariaLabel={`Socket ${task.name}, state ${tile.display}. Double-click to open details.`}
                    className={`${tile.card} ${
                      isInspected
                        ? 'ring-2 ring-[#F7F3EC]'
                        : isSelected
                          ? 'ring-1 ring-[#DF6B3B]'
                          : ''
                    }`}
                    header={
                      <>
                        <span className={`text-[10px] font-mono font-semibold uppercase tracking-wide truncate ${tile.label}`}>
                          {tile.display}
                        </span>
                        <span className="text-[10px] font-mono opacity-75 tabular-nums shrink-0">
                          {task.id.slice(0, 6)}
                        </span>
                      </>
                    }
                    body={
                      <div className="text-xs font-medium leading-[16px] line-clamp-2 [overflow-wrap:anywhere]">
                        {task.name}
                      </div>
                    }
                    footer={
                      <>
                        <span className="min-w-0 flex-1 truncate text-[10px] font-mono opacity-80">
                          {task.systemKey || task.goalKey || task.taskKey}
                        </span>
                        {task.occupancy.leaseState === 'lease_valid' && (
                          <span className="text-[9px] font-mono uppercase tracking-wider shrink-0 opacity-90">
                            active
                          </span>
                        )}
                      </>
                    }
                  />
                );
              }}
            />
          )}
        </section>

        <aside className="border border-[#3B2A23] bg-[#1B120F] rounded-sm p-4 space-y-4">
          <div>
            <div className="flex items-center gap-2">
              <Shield className="w-4 h-4 text-[#DF6B3B]" />
              <h3 className="font-display font-semibold text-[#F7F3EC]">Worker / caller profiles</h3>
            </div>
            <p className="text-[10px] font-mono text-[#89776B] mt-1">
              Registry capability metadata and authenticated socket invocation roles.
            </p>
          </div>
          {workers.length === 0 ? (
            <div className="border border-dashed border-[#594337] px-3 py-5 text-center">
              <p className="text-xs text-[#CBBFB2]">No registered worker profiles or socket invocations.</p>
              <p className="text-[10px] text-[#806E62] mt-1">No suitability score is inferred without registered capability/history data.</p>
            </div>
          ) : (
            <div className="space-y-3 max-h-[520px] overflow-y-auto pr-1">
              {workers.map((worker, index) => (
                <div key={`${worker.source}-${worker.label}-${index}`} className="border border-[#382821] bg-[#170F0D] p-3 rounded-sm">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs text-[#F2EBE1] font-semibold truncate">{worker.name}</span>
                    <span className={`text-[9px] font-mono uppercase ${worker.enabled ? 'text-[#9BE2B2]' : 'text-[#F2A28F]'}`}>
                      {worker.enabled ? 'enabled' : 'expired / disabled'}
                    </span>
                  </div>
                  <div className="text-[10px] font-mono text-[#DF6B3B] mt-1">{worker.role}</div>
                  <div className="text-[9px] font-mono text-[#806E62] mt-1">{worker.label}</div>
                  {worker.capabilities.length > 0 && (
                    <div className="text-[9px] font-mono text-[#CBBFB2] mt-2">
                      {worker.capabilities.join(' · ')}
                    </div>
                  )}
                  {worker.source === 'intelligence_profile' && (
                    <div className="mt-2 space-y-1.5 text-[9px] font-mono text-[#A99688]">
                      {worker.domainAffinities && Object.keys(worker.domainAffinities).length > 0 && (
                        <div>domains: {Object.entries(worker.domainAffinities).map(([domain,score]) => `${domain} ${Math.round(score*100)}%`).join(' · ')}</div>
                      )}
                      {worker.toolFamiliarity && worker.toolFamiliarity.length > 0 && (
                        <div>tools: {worker.toolFamiliarity.join(' · ')}</div>
                      )}
                      {worker.modelFamilies && worker.modelFamilies.length > 0 && (
                        <div>models: {worker.modelFamilies.join(' · ')}</div>
                      )}
                      {worker.resourceCapacity && Object.keys(worker.resourceCapacity).length > 0 && (
                        <div>resources: {Object.entries(worker.resourceCapacity).map(([key,value]) => `${key}=${String(value)}`).join(' · ')}</div>
                      )}
                    </div>
                  )}
                  <div className="text-[9px] font-mono text-[#806E62] mt-2">
                    {worker.source === 'socket_invocation' ? 'expires ' + formatWhen(worker.expiresAt) : 'seen ' + formatWhen(worker.lastSeenAt)}
                  </div>
                </div>
              ))}
            </div>
          )}
          <div className="border-t border-[#382821] pt-3 space-y-2">
            <div className="flex items-center gap-2 text-[10px] uppercase tracking-wider font-mono text-[#DF6B3B]">
              <Database className="w-3.5 h-3.5" /> Authority model
            </div>
            <p className="text-[10px] leading-relaxed text-[#A99688]">
              This view is a read-only projection. Claims and lifecycle mutations must use the authenticated ATAX MCP operations, which enforce goal scope, current fencing tokens, leases, tool grants and context budgets.
            </p>
            <p className="text-[10px] leading-relaxed text-[#A99688]">
              Actor labels are audit attribution only; orchestrator, author, executor and verifier roles do not require separate identities.
            </p>
          </div>
        </aside>
      </div>

      <div className="flex items-center justify-between text-[9px] font-mono text-[#715F54]">
        <span>Canonical snapshot · {formatWhen(snapshot?.fetchedAt || null)}</span>
        <span className="tabular-nums">{formatTokens(totalBudgetUsed)} aggregate budget tokens consumed</span>
      </div>

      {inspectedTask && (
        <div className="fixed inset-0 z-50 flex justify-end bg-black/55" onClick={() => setInspectedTaskId(null)}>
          <div
            role="dialog"
            aria-label={`Socket details for ${inspectedTask.name}`}
            onClick={(event) => event.stopPropagation()}
            className="w-full max-w-2xl h-full bg-[#160E0C] border-l border-[#4A362D] shadow-2xl flex flex-col"
          >
            {(() => {
              const tile = stateTileStyle(inspectedTask.status);
              const leaseTone = inspectedTask.occupancy.leaseState === 'lease_valid'
                ? 'text-[#9BE2B2]'
                : inspectedTask.occupancy.leaseState === 'lease_expired'
                  ? 'text-[#F2A28F]'
                  : 'text-[#89776B]';
              return (
                <>
                  <div className="flex items-start justify-between gap-4 px-5 py-4 border-b border-[#382821] bg-[#1A110E]">
                    <div className="min-w-0">
                      <div className="flex items-center gap-2 text-[11px] font-mono">
                        <span className={`font-semibold uppercase ${tile.label}`}>{tile.display}</span>
                        <span className="text-[#89776B]">·</span>
                        <span className="text-[#DF6B3B] truncate">{inspectedTask.taskKey}</span>
                        {inspectedTask.executionModel === 'bounded-v2' && (
                          <>
                            <span className="text-[#89776B]">·</span>
                            <span className="text-[#B6D2F2]">bounded-v2</span>
                          </>
                        )}
                      </div>
                      <h3 className="mt-1 font-display text-lg font-bold text-[#F7F3EC] [overflow-wrap:anywhere]">
                        {inspectedTask.name}
                      </h3>
                      {inspectedTask.description && (
                        <p className="text-xs text-[#B9AA9D] mt-1 [overflow-wrap:anywhere]">
                          {inspectedTask.description}
                        </p>
                      )}
                    </div>
                    <button
                      type="button"
                      aria-label="Close socket details"
                      onClick={() => setInspectedTaskId(null)}
                      className="p-1.5 border border-[#3F2E27] bg-[#211613] text-[#D8CFC2] hover:text-[#F7F3EC] hover:border-[#DF6B3B] rounded-sm shrink-0"
                    >
                      <X className="w-4 h-4" />
                    </button>
                  </div>

                  <div className="flex-1 overflow-y-auto px-5 py-4 space-y-4">
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      <div className="border border-[#382821] bg-[#170F0D] p-3.5 rounded-sm space-y-1">
                        <div className="text-[10px] font-mono uppercase tracking-wider text-[#89776B]">Claim / lease</div>
                        <div className={`text-xs font-mono font-semibold ${leaseTone}`}>{leaseLabel(inspectedTask)}</div>
                        <div className="text-[11px] text-[#CBBFB2] truncate">
                          {inspectedTask.occupancy.agentDisplayLabel || 'No active claimant'}
                        </div>
                        <div className="text-[10px] font-mono text-[#806E62]">
                          Expires: {formatWhen(inspectedTask.occupancy.claimExpiresAt)}
                        </div>
                        <div className="text-[10px] font-mono text-[#806E62]">
                          Heartbeat: {formatWhen(inspectedTask.occupancy.heartbeatAt)}
                        </div>
                      </div>

                      <div className="border border-[#382821] bg-[#170F0D] p-3.5 rounded-sm space-y-2">
                        <div className="flex items-center justify-between text-[10px] font-mono text-[#A99688]">
                          <span className="uppercase tracking-wider text-[#89776B]">Budget / context</span>
                          <span className="tabular-nums">cursor {inspectedTask.nextContextOffset}</span>
                        </div>
                        <BudgetMeter task={inspectedTask} />
                        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[10px] font-mono text-[#A99688] pt-1">
                          <span className="inline-flex items-center gap-1"><Cpu className="w-3 h-3" /> {inspectedTask.taskRole} · loop {inspectedTask.loopScriptStatus}</span>
                          <span className="inline-flex items-center gap-1"><GitBranch className="w-3 h-3" /> {inspectedTask.childCount} children</span>
                        </div>
                      </div>
                    </div>

                    <div className="flex items-center justify-between gap-2 border border-[#382821] bg-[#170F0D] px-3.5 py-2.5 rounded-sm">
                      <div className="text-[11px] text-[#B9AA9D]">
                        Evaluate worker capability and historical evidence fit for this socket.
                      </div>
                      <button
                        type="button"
                        onClick={() => void fetchSuitability(inspectedTask.id)}
                        disabled={suitabilityLoading && suitabilityTaskId === inspectedTask.id}
                        className="inline-flex items-center gap-2 border border-[#684331] bg-[#241814] hover:bg-[#332019] disabled:opacity-50 text-[#E8CDB7] px-3 py-1.5 text-[11px] font-mono rounded-sm whitespace-nowrap shrink-0"
                      >
                        {suitabilityLoading && suitabilityTaskId === inspectedTask.id
                          ? <Loader2 className="w-3.5 h-3.5 animate-spin" />
                          : <Cpu className="w-3.5 h-3.5" />}
                        Assess suitability
                      </button>
                    </div>

                    {suitabilityTaskId === inspectedTask.id && (
                      <div className="border border-[#382821] bg-[#170F0D] p-4 space-y-3 rounded-sm">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div>
                            <h4 className="text-[10px] font-mono uppercase tracking-wider text-[#DF6B3B]">
                              Explainable suitability · {suitability?.candidate_count ?? 0} candidates
                            </h4>
                            <p className="text-[10px] text-[#89776B] mt-1">
                              Suitability ranks possible fits; it never grants authorization or claims this task.
                            </p>
                          </div>
                          {suitability && (
                            <span className="text-[9px] font-mono text-[#806E62]">
                              {formatWhen(suitability.evaluated_at)}
                            </span>
                          )}
                        </div>
                        {suitabilityLoading && (
                          <div className="flex items-center gap-2 text-[11px] font-mono text-[#B9AA9D]">
                            <Loader2 className="w-3.5 h-3.5 animate-spin" /> Evaluating registered capability and evidence signals…
                          </div>
                        )}
                        {suitabilityError && (
                          <p role="alert" className="text-[11px] text-[#F2A28F] font-mono">{suitabilityError}</p>
                        )}
                        {!suitabilityLoading && suitability && suitability.candidates.length === 0 && (
                          <p className="text-[11px] text-[#A99688]">
                            No registered, enabled worker candidates. No synthetic candidate or fallback score was generated.
                          </p>
                        )}
                        {suitability?.candidates.map((candidate, index) => (
                          <div key={candidate.evaluation_id} className="border border-[#382821] bg-[#1B120F] p-3 rounded-sm">
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <div className="min-w-0">
                                <div className="text-[11px] font-semibold text-[#F7F3EC] truncate">
                                  {index + 1}. {candidate.agent_name}
                                </div>
                                <div className="text-[9px] font-mono text-[#89776B] mt-0.5">
                                  {candidate.agent_type} · {candidate.agent_id}
                                </div>
                              </div>
                              <div className="text-right">
                                <div className="text-sm font-mono font-bold text-[#F5C979] tabular-nums">
                                  {(candidate.suitability_score * 100).toFixed(1)}%
                                </div>
                                <div className={`text-[9px] font-mono ${candidate.capability_complete ? 'text-[#9BE2B2]' : 'text-[#F2A28F]'}`}>
                                  {candidate.capability_complete ? 'capability-complete' : 'missing required capabilities'}
                                </div>
                              </div>
                            </div>
                            <div className="grid grid-cols-2 md:grid-cols-4 gap-2 mt-3">
                              {Object.entries(candidate.components).map(([key, value]) => (
                                <div key={key} className="min-w-0">
                                  <div className="flex items-center justify-between gap-1 text-[8px] font-mono text-[#A99688]">
                                    <span className="truncate">{key.replaceAll('_', ' ')}</span>
                                    <span className="tabular-nums">{(value * 100).toFixed(0)}</span>
                                  </div>
                                  <div className="h-1 bg-[#120C0A] mt-1 overflow-hidden">
                                    <div className="h-full bg-[#B66C42]" style={{ width: `${Math.max(0, Math.min(100, value * 100))}%` }} />
                                  </div>
                                </div>
                              ))}
                            </div>
                            <div className="flex flex-wrap gap-x-3 gap-y-1 mt-3 text-[9px] font-mono text-[#806E62] tabular-nums">
                              <span>claims {candidate.evidence.claim_count ?? 0}</span>
                              <span>verified {candidate.evidence.verified_count ?? 0}</span>
                              <span>predicate pass {candidate.evidence.predicate_passed_count ?? 0}/{candidate.evidence.predicate_count ?? 0}</span>
                              <span>context samples {candidate.evidence.context_samples ?? 0}</span>
                              <span>latency {candidate.evidence.average_latency_ms ? `${Math.round(candidate.evidence.average_latency_ms)}ms` : 'n/a'}</span>
                              <span>tools {candidate.evidence.matched_tools ?? 0}/{candidate.evidence.required_tools ?? 0}</span>
                            </div>
                          </div>
                        ))}
                      </div>
                    )}

                    <TaskDetails task={inspectedTask} />
                  </div>
                </>
              );
            })()}
          </div>
        </div>
      )}
    </div>
  );
}
