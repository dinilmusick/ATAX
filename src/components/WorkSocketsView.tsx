import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  Bot,
  CheckCircle2,
  Clock3,
  Cpu,
  GitBranch,
  Loader2,
  RefreshCw,
  Search,
  Shield,
  TimerReset,
  UserCheck,
  Workflow,
  X,
} from 'lucide-react';
import type {
  WorkSocketSubstrateResponse,
  WorkSocketSuitabilityResponse,
  WorkSocketTaskRecord,
  WorkSocketWorkerRecord,
} from '../types/substrate';
import { getActivityToken } from '../utils/executionProjection';
import { StatusLed } from './StatusLed';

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

function leaseLabel(task: WorkSocketTaskRecord): string {
  const state = task.occupancy.leaseState;
  if (state === 'lease_valid') return 'Lease active';
  if (state === 'lease_expired') return 'Lease expired';
  if (state === 'no_claim') return 'Unclaimed';
  return 'Lease unknown';
}

function TaskSocketGlyph({ task }: { task: WorkSocketTaskRecord }) {
  const activity = getActivityToken(task.activityState);
  const roleLower = (task.taskRole || '').toLowerCase();
  const isHuman = roleLower.includes('human');
  const isCoord = roleLower.includes('coord') || roleLower.includes('parent') || task.childCount > 0;
  const cls = 'w-9 h-9 shrink-0 transition-transform group-hover:scale-105';
  if (isHuman) {
    return <UserCheck className={cls} style={{ color: activity.color || '#F59E0B' }} aria-hidden="true" />;
  }
  if (isCoord) {
    return <GitBranch className={cls} style={{ color: activity.color || '#DF6B3B' }} aria-hidden="true" />;
  }
  if (task.status === 'running') {
    return <Bot className={cls} style={{ color: activity.color || '#38BDF8' }} aria-hidden="true" />;
  }
  return <Workflow className={cls} style={{ color: activity.color || '#DF6B3B' }} aria-hidden="true" />;
}

function WorkerProfileGlyph({ worker }: { worker: WorkSocketWorkerRecord }) {
  const roleLower = (worker.role || '').toLowerCase();
  const cls = `w-7 h-7 shrink-0 ${worker.enabled ? 'text-[#DF6B3B]' : 'text-[#806E62]'}`;
  if (roleLower.includes('human')) {
    return <UserCheck className={cls} aria-hidden="true" />;
  }
  if (worker.source === 'intelligence_profile') {
    return <Cpu className={cls} aria-hidden="true" />;
  }
  return <Bot className={cls} aria-hidden="true" />;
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
      <div className="flex items-center justify-between gap-3 text-[10px] font-mono text-[#CBBFB2]">
        <span>{formatTokens(used)} / {formatTokens(task.budget.maxTotal)} tokens</span>
        <span>{ratio}%</span>
      </div>
      <div className="h-1.5 bg-[#120C0A] border border-[#4A362D] overflow-hidden">
        <div
          className={`h-full ${ratio >= 90 ? 'bg-[#C83214]' : ratio >= 75 ? 'bg-[#E09F3E]' : 'bg-[#6CC48E]'}`}
          style={{ width: `${ratio}%` }}
        />
      </div>
      <div className="flex justify-between text-[9px] text-[#89776B] font-mono">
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
    <div className="grid grid-cols-1 xl:grid-cols-3 gap-4 border-t border-[#382821] bg-[#170F0D] p-4">
      <section className="space-y-2">
        <h4 className="text-[10px] font-mono uppercase tracking-wider text-[#DF6B3B]">Task authority & hierarchy</h4>
        <div className="text-[11px] text-[#CBBFB2] space-y-1.5">
          <div>Task: <span className="font-mono text-[#F7F3EC]">{task.id}</span></div>
          <div>Parent: <span className="font-mono text-[#F7F3EC]">{task.parentTaskId || 'Root task'}</span></div>
          <div>Goal: <span className="font-mono text-[#F7F3EC]">{task.goalKey || task.goalName || task.goalId || '—'}</span></div>
          <div>System: <span className="font-mono text-[#F7F3EC]">{task.systemKey || '—'}</span></div>
          <div>Required capabilities: {task.requiredCapabilities.length
            ? task.requiredCapabilities.map((cap) => (
                <span key={cap} className="inline-block mr-1 mb-1 rounded-sm border border-[#4A362D] px-1.5 py-0.5 font-mono text-[10px]">{cap}</span>
              ))
            : <span className="font-mono">none declared</span>}
          </div>
          <div>Socket authority: {task.authority?.allowedSocketCapabilities.length
            ? task.authority.allowedSocketCapabilities.map((cap) => (
                <span key={cap} className="inline-block mr-1 mb-1 rounded-sm border border-[#4A362D] px-1.5 py-0.5 font-mono text-[10px]">{cap}</span>
              ))
            : <span className="font-mono">not provisioned</span>}
          </div>
          <div>Tool scopes: {task.authority?.allowedToolScopes.length
            ? task.authority.allowedToolScopes.join(' · ')
            : 'not provisioned'}</div>
          <div>Repository scope: {task.authority?.repositoryScope.length
            ? task.authority.repositoryScope.join(' · ')
            : 'none declared'}</div>
          <div>Resource ceiling: <span className="font-mono break-all">{task.authority ? JSON.stringify(task.authority.resourceScope) : 'not provisioned'}</span></div>
          <div>Authority version: <span className="font-mono">{task.authority?.authorityVersion ?? '—'}</span></div>
        </div>
      </section>

      <section className="space-y-2">
        <h4 className="text-[10px] font-mono uppercase tracking-wider text-[#DF6B3B]">Predicate evidence</h4>
        <div className="flex items-center gap-2 text-[11px] font-mono">
          <span className="text-[#9BE2B2]">{passed} passed</span>
          <span className="text-[#89776B]">·</span>
          <span className={failed > 0 ? 'text-[#F2A28F]' : 'text-[#B9AA9D]'}>{failed} failed/pending</span>
          <span className="text-[#89776B]">·</span>
          <span className="text-[#CBBFB2]">{task.predicates.length} receipts</span>
        </div>
        {task.predicates.length === 0 ? (
          <p className="text-[11px] text-[#806E62]">No predicate receipts recorded.</p>
        ) : (
          <div className="space-y-1.5 max-h-28 overflow-y-auto pr-1">
            {task.predicates.map((predicate, index) => (
              <div key={`${predicate.checkpointIndex}-${predicate.predicateKey}-${index}`} className="flex items-center justify-between gap-2 text-[10px] font-mono">
                <span className="text-[#CBBFB2] truncate">
                  #{predicate.checkpointIndex} {predicate.predicateKey}@{predicate.predicateVersion}
                </span>
                <span className={predicate.passed ? 'text-[#9BE2B2]' : 'text-[#F2A28F]'}>
                  {predicate.passed ? 'PASS' : 'NOT PASS'}
                </span>
                <span className="text-[#89776B]">{predicate.evidenceCount} evidence</span>
              </div>
            ))}
          </div>
        )}
      </section>

      <section className="space-y-2">
        <h4 className="text-[10px] font-mono uppercase tracking-wider text-[#DF6B3B]">Recent audit events</h4>
        {task.events.length === 0 ? (
          <p className="text-[11px] text-[#806E62]">No task events available.</p>
        ) : (
          <div className="space-y-1.5 max-h-28 overflow-y-auto pr-1">
            {task.events.map((event, index) => (
              <div key={`${event.eventType}-${event.occurredAt}-${index}`} className="border-l border-[#684331] pl-2">
                <div className="flex items-center justify-between gap-2 text-[10px] font-mono">
                  <span className="text-[#DFE4D8]">{event.eventType}</span>
                  <span className="text-[#89776B]">{formatWhen(event.occurredAt)}</span>
                </div>
                <p className="text-[10px] text-[#A99688] break-words">{event.message}</p>
                {event.actorLabel && <p className="text-[9px] text-[#806E62] font-mono">actor {event.actorLabel}</p>}
              </div>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}

export function WorkSocketsView({ refreshTick = 0, onLoadingChange }: WorkSocketsViewProps) {
  const [snapshot, setSnapshot] = useState<WorkSocketSubstrateResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [statusFilter, setStatusFilter] = useState('all');
  const [query, setQuery] = useState('');
  const [selectedTaskId, setSelectedTaskId] = useState<string | null>(null);
  const [selectedWorkerKey, setSelectedWorkerKey] = useState<string | null>(null);
  const [suitabilityTaskId, setSuitabilityTaskId] = useState<string | null>(null);
  const [suitability, setSuitability] = useState<WorkSocketSuitabilityResponse | null>(null);
  const [suitabilityLoading, setSuitabilityLoading] = useState(false);
  const [suitabilityError, setSuitabilityError] = useState<string | null>(null);

  const parseJsonSafely = async <T,>(response: Response): Promise<T & { error?: string }> => {
    const raw = await response.text();
    if (!raw.trim()) return {} as T & { error?: string };
    try {
      return JSON.parse(raw) as T & { error?: string };
    } catch {
      throw new Error(`WorkSocket API returned non-JSON response (HTTP ${response.status}).`);
    }
  };

  const fetchWorkSockets = useCallback(async (signal?: AbortSignal) => {
    setLoading(true);
    onLoadingChange?.(true);
    setError(null);
    try {
      const response = await fetch('/api/substrate/worksockets', { signal, cache: 'no-store' });
      const payload = await parseJsonSafely<WorkSocketSubstrateResponse>(response);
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

  const fetchSuitability = useCallback(async (taskId: string) => {
    setSuitabilityTaskId(taskId);
    setSuitability(null);
    setSuitabilityError(null);
    setSuitabilityLoading(true);
    try {
      const response = await fetch(`/api/substrate/worksockets/${encodeURIComponent(taskId)}/suitability`, {
        cache: 'no-store',
      });
      const payload = await parseJsonSafely<WorkSocketSuitabilityResponse>(response);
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
    return tasks.filter((task) => {
      const statusMatch = statusFilter === 'all' || task.status === statusFilter;
      const searchMatch = !needle || [
        task.name, task.taskKey, task.goalKey, task.goalName, task.systemKey,
        task.id, task.parentTaskId, task.occupancy.agentDisplayLabel,
      ].filter(Boolean).join(' ').toLowerCase().includes(needle);
      return statusMatch && searchMatch;
    });
  }, [tasks, statusFilter, query]);

  const selectedTask = useMemo(
    () => tasks.find((t) => t.id === selectedTaskId) || null,
    [tasks, selectedTaskId]
  );

  const selectedWorker = useMemo(() => {
    if (!selectedWorkerKey) return null;
    return (
      workers.find((w, index) => `${w.source}-${w.label}-${index}` === selectedWorkerKey) || null
    );
  }, [workers, selectedWorkerKey]);

  const totalBudgetUsed = tasks.reduce((sum, task) => task.budget
    ? sum + task.budget.inputUsed + task.budget.outputUsed
    : sum, 0);

  return (
    <div className="space-y-6">
      <div className="flex flex-col xl:flex-row xl:items-center justify-between gap-4 border-b border-[#382821] pb-4">
        <h2 className="font-display text-2xl font-bold tracking-tight text-[#F7F3EC]">WorkSocket Operations</h2>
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
            aria-label="Refresh WorkSockets"
            title="Refresh"
            onClick={() => void fetchWorkSockets()}
            className="p-2 border border-[#684331] bg-[#241814] hover:bg-[#332019] text-[#F7F3EC] rounded-sm cursor-pointer"
          >
            <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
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

      <div className="grid grid-cols-1 xl:grid-cols-[minmax(0,1fr)_320px] gap-4 items-start">
        <section className="border border-[#3B2A23] bg-[#1B120F] rounded-sm overflow-hidden">
          <div className="flex items-center justify-between gap-3 px-4 py-3 border-b border-[#382821]">
            <div>
              <h3 className="font-display font-semibold text-[#F7F3EC]">Task sockets</h3>
              <p className="text-[10px] text-[#89776B] font-mono mt-0.5">
                {filteredTasks.length} tiles · {formatTokens(totalBudgetUsed)} tokens used · Click tile to inspect
              </p>
            </div>
            {loading && <Loader2 className="w-4 h-4 text-[#DF6B3B] animate-spin" />}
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
            <div
              role="grid"
              aria-label="Task socket tiles"
              className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6 gap-2.5 p-3 max-h-[380px] overflow-y-auto"
            >
              {filteredTasks.map((task) => {
                const isSelected = selectedTaskId === task.id;
                return (
                  <button
                    key={task.id}
                    type="button"
                    data-socket-tile={task.id}
                    data-testid={`work-socket-tile-${task.id}`}
                    aria-pressed={isSelected}
                    title={`${task.name} (${task.taskKey}) — ${leaseLabel(task)}`}
                    onClick={() => setSelectedTaskId(isSelected ? null : task.id)}
                    className={`group relative h-[112px] px-2.5 py-2 rounded-sm border flex flex-col items-center justify-between text-center transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#DF6B3B] cursor-pointer select-none overflow-hidden ${
                      isSelected
                        ? 'bg-[#291B17] border-[#DF6B3B] shadow-[0_0_0_1px_rgba(223,107,59,0.4)]'
                        : 'bg-[#211613] border-[#433129] hover:border-[#DF6B3B] hover:bg-[#291B17]'
                    }`}
                  >
                    <div className="w-full flex items-center justify-between gap-1 shrink-0">
                      <span className="font-mono text-[9px] text-[#DF6B3B] truncate">
                        {task.taskKey}
                      </span>
                      <StatusLed status={task.status} leaseState={task.occupancy.leaseState} size="sm" />
                    </div>

                    <div className="flex-1 flex items-center justify-center min-h-0 py-0.5">
                      <TaskSocketGlyph task={task} />
                    </div>

                    <div className="w-full min-w-0 shrink-0 space-y-0.5">
                      <div className="font-display text-[11px] font-semibold text-[#F7F3EC] leading-tight truncate">
                        {task.name}
                      </div>
                      <div className="font-mono text-[9px] text-[#89776B] truncate">
                        {leaseLabel(task)}
                      </div>
                    </div>
                  </button>
                );
              })}
            </div>
          )}

          {/* Selected Socket Inspector Panel */}
          {selectedTask && (
            <div
              data-testid="selected-work-socket-inspector"
              className="border-t border-[#4A362D] bg-[#140D0B]"
            >
              <div className="px-4 py-3 flex flex-wrap items-center justify-between gap-3 bg-[#1A110E] border-b border-[#382821]">
                <div className="min-w-0 flex-1 space-y-1">
                  <div className="flex items-center flex-wrap gap-2">
                    <StatusLed status={selectedTask.status} leaseState={selectedTask.occupancy.leaseState} size="sm" />
                    <span className="font-mono text-[11px] font-semibold text-[#DF6B3B]">
                      {selectedTask.taskKey}
                    </span>
                    <span
                      className="inline-flex items-center gap-1 text-[9px] font-mono px-1.5 py-0.5 border rounded-sm"
                      style={{
                        color: getActivityToken(selectedTask.activityState).color,
                        borderColor: getActivityToken(selectedTask.activityState).borderColor,
                        backgroundColor: getActivityToken(selectedTask.activityState).bgColor,
                      }}
                    >
                      <span>{getActivityToken(selectedTask.activityState).label}</span>
                    </span>
                    {selectedTask.executionModel === 'bounded-v2' && (
                      <span className="text-[9px] font-mono text-[#B6D2F2] border border-[#486587] px-1.5 py-0.5 rounded-sm">
                        bounded-v2
                      </span>
                    )}
                    <span className="text-[10px] font-mono text-[#A99688]">
                      {leaseLabel(selectedTask)} · {selectedTask.occupancy.agentDisplayLabel || 'No claimant'}
                    </span>
                  </div>
                  <h4 className="font-display text-base font-bold text-[#F7F3EC] truncate">
                    {selectedTask.name}
                  </h4>
                  <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[10px] font-mono text-[#A99688]">
                    <span className="inline-flex items-center gap-1">
                      <Cpu className="w-3 h-3" /> {selectedTask.taskRole} · loop {selectedTask.loopScriptStatus}
                    </span>
                    <span className="inline-flex items-center gap-1">
                      <CheckCircle2 className="w-3 h-3" /> {selectedTask.predicates.filter((p) => p.passed).length}/{selectedTask.predicates.length} predicates
                    </span>
                    <span className="inline-flex items-center gap-1">
                      <TimerReset className="w-3 h-3" /> heartbeat {formatWhen(selectedTask.occupancy.heartbeatAt)}
                    </span>
                  </div>
                </div>

                <div className="flex items-center gap-3 shrink-0">
                  <BudgetMeter task={selectedTask} />
                  <button
                    type="button"
                    onClick={() => void fetchSuitability(selectedTask.id)}
                    disabled={suitabilityLoading && suitabilityTaskId === selectedTask.id}
                    className="inline-flex items-center gap-2 border border-[#684331] bg-[#241814] hover:bg-[#332019] disabled:opacity-50 text-[#E8CDB7] px-2.5 py-1.5 text-[10px] font-mono rounded-sm cursor-pointer"
                  >
                    {suitabilityLoading && suitabilityTaskId === selectedTask.id
                      ? <Loader2 className="w-3 h-3 animate-spin" />
                      : <Cpu className="w-3 h-3" />}
                    Assess suitability
                  </button>
                  <button
                    type="button"
                    aria-label="Close socket inspector"
                    onClick={() => setSelectedTaskId(null)}
                    className="p-1.5 border border-[#4A362D] bg-[#211613] hover:border-[#DF6B3B] text-[#B9AA9D] hover:text-[#F7F3EC] rounded-xs cursor-pointer"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>

              <TaskDetails task={selectedTask} />

              {suitabilityTaskId === selectedTask.id && (
                <div className="border-t border-[#382821] bg-[#170F0D] p-4 space-y-3">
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
                          <div className="text-sm font-mono font-bold text-[#F5C979]">
                            {(candidate.suitability_score * 100).toFixed(1)}%
                          </div>
                          <div className={`text-[9px] font-mono ${candidate.capability_complete ? 'text-[#9BE2B2]' : 'text-[#F2A28F]'}`}>
                            {candidate.capability_complete ? 'capability-complete' : 'missing required capabilities'}
                          </div>
                        </div>
                      </div>
                      <div className="grid grid-cols-2 md:grid-cols-4 xl:grid-cols-8 gap-2 mt-3">
                        {Object.entries(candidate.components).map(([key, value]) => (
                          <div key={key} className="min-w-0">
                            <div className="flex items-center justify-between gap-1 text-[8px] font-mono text-[#A99688]">
                              <span className="truncate">{key.replaceAll('_', ' ')}</span>
                              <span>{(value * 100).toFixed(0)}</span>
                            </div>
                            <div className="h-1 bg-[#120C0A] mt-1 overflow-hidden">
                              <div className="h-full bg-[#B66C42]" style={{ width: `${Math.max(0, Math.min(100, value * 100))}%` }} />
                            </div>
                          </div>
                        ))}
                      </div>
                      <div className="flex flex-wrap gap-x-3 gap-y-1 mt-3 text-[9px] font-mono text-[#806E62]">
                        <span>claims {candidate.evidence.claim_count ?? 0}</span>
                        <span>verified {candidate.evidence.verified_count ?? 0}</span>
                        <span>predicate pass {candidate.evidence.predicate_passed_count ?? 0}/{candidate.evidence.predicate_count ?? 0}</span>
                        <span>context samples {candidate.evidence.context_samples ?? 0}</span>
                        <span>latency {candidate.evidence.average_latency_ms ? `${Math.round(candidate.evidence.average_latency_ms)}ms` : 'n/a'}</span>
                        <span>tools {candidate.evidence.matched_tools ?? 0}/{candidate.evidence.required_tools ?? 0}</span>
                      </div>
                    </div>
                  ))}
                  <p className="text-[9px] font-mono text-[#806E62]">
                    {suitability?.authorization_note || 'A canonical claim RPC is still required. Ranking never authorizes execution.'}
                  </p>
                </div>
              )}
            </div>
          )}
        </section>

        <aside className="border border-[#3B2A23] bg-[#1B120F] rounded-sm p-4 space-y-3">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Shield className="w-4 h-4 text-[#DF6B3B]" />
              <h3 className="font-display font-semibold text-[#F7F3EC]">Worker / caller profiles</h3>
            </div>
            <span className="font-mono text-[10px] text-[#89776B]">{workers.length}</span>
          </div>
          {workers.length === 0 ? (
            <div className="border border-dashed border-[#594337] px-3 py-5 text-center text-xs text-[#CBBFB2]">
              No worker profiles
            </div>
          ) : (
            <div className="space-y-3">
              <div
                role="grid"
                aria-label="Worker profile tiles"
                className="grid grid-cols-2 gap-2 max-h-[380px] overflow-y-auto pr-0.5"
              >
                {workers.map((worker, index) => {
                  const key = `${worker.source}-${worker.label}-${index}`;
                  const isSelected = selectedWorkerKey === key;
                  return (
                    <button
                      key={key}
                      type="button"
                      data-worker-tile={key}
                      aria-pressed={isSelected}
                      title={`${worker.name} — ${worker.role}`}
                      onClick={() => setSelectedWorkerKey(isSelected ? null : key)}
                      className={`group relative h-[96px] px-2 py-2 rounded-sm border flex flex-col items-center justify-between text-center transition-colors cursor-pointer select-none overflow-hidden ${
                        isSelected
                          ? 'bg-[#291B17] border-[#DF6B3B]'
                          : 'bg-[#211613] border-[#433129] hover:border-[#DF6B3B] hover:bg-[#291B17]'
                      }`}
                    >
                      <div className="w-full flex items-center justify-end">
                        <StatusLed status={worker.enabled ? 'active' : 'blocked'} size="sm" />
                      </div>
                      <div className="flex-1 flex items-center justify-center min-h-0">
                        <WorkerProfileGlyph worker={worker} />
                      </div>
                      <div className="w-full min-w-0 space-y-0.5">
                        <div className="font-display text-[11px] font-semibold text-[#F2EBE1] truncate">
                          {worker.name}
                        </div>
                        <div className="font-mono text-[9px] text-[#DF6B3B] truncate">
                          {worker.role}
                        </div>
                      </div>
                    </button>
                  );
                })}
              </div>

              {selectedWorker && (
                <div className="border border-[#4A362D] bg-[#170F0D] p-3 rounded-sm space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <div className="min-w-0">
                      <div className="text-xs font-semibold text-[#F2EBE1] truncate">{selectedWorker.name}</div>
                      <div className="text-[10px] font-mono text-[#DF6B3B]">{selectedWorker.role}</div>
                    </div>
                    <button
                      type="button"
                      aria-label="Close worker inspector"
                      onClick={() => setSelectedWorkerKey(null)}
                      className="p-1 text-[#89776B] hover:text-[#F7F3EC] cursor-pointer"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  </div>
                  <div className="text-[9px] font-mono text-[#806E62]">{selectedWorker.label}</div>
                  {selectedWorker.capabilities.length > 0 && (
                    <div className="flex flex-wrap gap-1">
                      {selectedWorker.capabilities.map((capability) => (
                        <span key={capability} className="text-[9px] font-mono border border-[#4A362D] px-1 py-0.5 text-[#CBBFB2]">
                          {capability}
                        </span>
                      ))}
                    </div>
                  )}
                  {selectedWorker.source === 'intelligence_profile' && (
                    <div className="space-y-1 text-[9px] font-mono text-[#A99688]">
                      {selectedWorker.domainAffinities && Object.keys(selectedWorker.domainAffinities).length > 0 && (
                        <div>domains: {Object.entries(selectedWorker.domainAffinities).map(([domain, score]) => `${domain} ${Math.round(score * 100)}%`).join(' · ')}</div>
                      )}
                      {selectedWorker.toolFamiliarity && selectedWorker.toolFamiliarity.length > 0 && (
                        <div>tools: {selectedWorker.toolFamiliarity.join(' · ')}</div>
                      )}
                      {selectedWorker.modelFamilies && selectedWorker.modelFamilies.length > 0 && (
                        <div>models: {selectedWorker.modelFamilies.join(' · ')}</div>
                      )}
                      {selectedWorker.resourceCapacity && Object.keys(selectedWorker.resourceCapacity).length > 0 && (
                        <div>resources: {Object.entries(selectedWorker.resourceCapacity).map(([key, value]) => `${key}=${String(value)}`).join(' · ')}</div>
                      )}
                    </div>
                  )}
                  <div className="text-[9px] font-mono text-[#806E62]">
                    {selectedWorker.source === 'socket_invocation' ? 'expires ' + formatWhen(selectedWorker.expiresAt) : 'seen ' + formatWhen(selectedWorker.lastSeenAt)}
                  </div>
                </div>
              )}
            </div>
          )}
        </aside>
      </div>
    </div>
  );
}
