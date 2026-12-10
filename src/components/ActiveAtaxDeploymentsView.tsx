import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Activity, AlertTriangle, CheckCircle2, Clock, ExternalLink, PauseCircle, Server } from 'lucide-react';
import type { ActiveAtaxDeploymentsSubstrateResponse, AtaxDeploymentRecord } from '../types/substrate';
import { useSubstrateEvents } from '../hooks/useSubstrateEvents';

interface ActiveAtaxDeploymentsViewProps {
  refreshTick: number;
  onLoadingChange?: (loading: boolean) => void;
}

function formatAge(seconds: number | null): string {
  if (seconds === null || !Number.isFinite(seconds)) return '—';
  if (seconds < 60) return `${seconds}s ago`;
  const mins = Math.floor(seconds / 60);
  if (mins < 60) return `${mins}m ${seconds % 60}s ago`;
  const hrs = Math.floor(mins / 60);
  return `${hrs}h ${mins % 60}m ago`;
}

function formatTimestamp(iso: string | null): string {
  if (!iso) return '—';
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return '—';
  return new Date(ms).toLocaleString();
}

function statusBadgeStyle(status: string, eligible: boolean): string {
  if (eligible && status === 'active') {
    return 'bg-emerald-500/15 text-emerald-300 border-emerald-500/40';
  }
  if (status === 'draining') {
    return 'bg-amber-500/15 text-amber-300 border-amber-500/40';
  }
  if (status === 'stale') {
    return 'bg-orange-500/15 text-orange-300 border-orange-500/40';
  }
  return 'bg-rose-500/15 text-rose-300 border-rose-500/40';
}

export function ActiveAtaxDeploymentsView({ refreshTick, onLoadingChange }: ActiveAtaxDeploymentsViewProps) {
  const [data, setData] = useState<ActiveAtaxDeploymentsSubstrateResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [filter, setFilter] = useState<'all' | 'active' | 'stale' | 'draining' | 'disabled'>('all');

  const loadDeployments = useCallback(async () => {
    onLoadingChange?.(true);
    try {
      const res = await fetch('/api/atax-deployments', { cache: 'no-store' });
      const text = await res.text();
      let parsed: unknown = null;
      try {
        parsed = text ? JSON.parse(text) : null;
      } catch {
        throw new Error(`ATAX Deployments API returned non-JSON response (HTTP ${res.status})`);
      }
      if (!res.ok) {
        const msg =
          parsed && typeof parsed === 'object' && 'error' in parsed
            ? String((parsed as { error?: unknown }).error)
            : `HTTP ${res.status}`;
        throw new Error(msg);
      }
      setData(parsed as ActiveAtaxDeploymentsSubstrateResponse);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load active ATAX deployments.');
    } finally {
      onLoadingChange?.(false);
    }
  }, [onLoadingChange]);

  useEffect(() => {
    void loadDeployments();
  }, [loadDeployments, refreshTick]);

  const { connected: realtimeConnected } = useSubstrateEvents({
    tables: ['atax_workers', 'atax_work_triggers'],
    onEvent: () => {
      void loadDeployments();
    },
  });

  const deployments = data?.deployments ?? [];
  const triggers = data?.recentTriggers ?? [];

  const counts = useMemo(() => {
    let active = 0;
    let eligible = 0;
    let stale = 0;
    let activeInvocations = 0;
    let totalInvocations = 0;
    for (const d of deployments) {
      if (d.status === 'active') active += 1;
      if (d.eligible) eligible += 1;
      if (d.status === 'stale' || d.status === 'disabled' || d.status === 'draining') stale += 1;
      activeInvocations += d.activeInvocations;
      totalInvocations += d.invocationCount;
    }
    return { active, eligible, stale, activeInvocations, totalInvocations };
  }, [deployments]);

  const filteredDeployments = useMemo(() => {
    if (filter === 'all') return deployments;
    return deployments.filter((d) => d.status === filter);
  }, [deployments, filter]);

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="font-display text-lg font-bold tracking-wider uppercase text-[var(--atax-theme-node-text)] flex items-center gap-2">
            <Server className="w-5 h-5 text-[var(--atax-theme-accent)]" />
            Active ATAX Deployments
          </h1>
          <p className="text-xs text-[var(--atax-theme-text)]/70 mt-0.5">
            Canonical ATAX deployment registry. Stale threshold:{' '}
            {data?.staleThresholdSeconds ?? 18000}s.
          </p>
        </div>
        <span className="inline-flex items-center gap-2 text-xs text-[var(--atax-theme-text)]/80 font-mono">
          <span
            className={`w-2 h-2 rounded-full ${
              realtimeConnected ? 'bg-emerald-400' : 'bg-amber-400'
            }`}
          />
          {realtimeConnected ? 'Realtime live stream' : 'Connecting stream…'}
        </span>
      </div>

      {error && (
        <div className="rounded-sm border border-rose-500/40 bg-rose-500/10 px-4 py-3 text-sm text-rose-200 flex items-center gap-2">
          <AlertTriangle className="w-4 h-4 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      {/* KPI Summary */}
      <div className="grid grid-cols-2 sm:grid-cols-5 gap-3">
        <div className="rounded-sm border border-[var(--atax-theme-node-border)] bg-[var(--atax-theme-canvas-panel)] p-3">
          <div className="text-[11px] uppercase tracking-wider text-[var(--atax-theme-text)]/60">Registered</div>
          <div className="text-xl font-bold text-[var(--atax-theme-node-text)] mt-1">{deployments.length}</div>
        </div>
        <div className="rounded-sm border border-[var(--atax-theme-node-border)] bg-[var(--atax-theme-canvas-panel)] p-3">
          <div className="text-[11px] uppercase tracking-wider text-[var(--atax-theme-text)]/60">Eligible Now</div>
          <div className="text-xl font-bold text-emerald-300 mt-1">{counts.eligible}</div>
        </div>
        <div className="rounded-sm border border-[var(--atax-theme-node-border)] bg-[var(--atax-theme-canvas-panel)] p-3">
          <div className="text-[11px] uppercase tracking-wider text-[var(--atax-theme-text)]/60">Inactive / Stale</div>
          <div className="text-xl font-bold text-amber-300 mt-1">{counts.stale}</div>
        </div>
        <div className="rounded-sm border border-[var(--atax-theme-node-border)] bg-[var(--atax-theme-canvas-panel)] p-3">
          <div className="text-[11px] uppercase tracking-wider text-[var(--atax-theme-text)]/60">Active Invocations</div>
          <div className="text-xl font-bold text-[var(--atax-theme-accent)] mt-1">{counts.activeInvocations}</div>
        </div>
        <div className="rounded-sm border border-[var(--atax-theme-node-border)] bg-[var(--atax-theme-canvas-panel)] p-3">
          <div className="text-[11px] uppercase tracking-wider text-[var(--atax-theme-text)]/60">Total Invocations</div>
          <div className="text-xl font-bold text-[var(--atax-theme-node-text)] mt-1">{counts.totalInvocations}</div>
        </div>
      </div>

      {/* Filter Bar */}
      <div className="flex flex-wrap items-center gap-2">
        {(['all', 'active', 'stale', 'draining', 'disabled'] as const).map((statusKey) => (
          <button
            key={statusKey}
            type="button"
            onClick={() => setFilter(statusKey)}
            className={`px-3 py-1 rounded-xs text-xs font-medium uppercase tracking-wider border transition-colors ${
              filter === statusKey
                ? 'border-[var(--atax-theme-accent)] bg-[var(--atax-theme-accent)]/15 text-[var(--atax-theme-node-text)]'
                : 'border-[var(--atax-theme-node-border)] bg-[var(--atax-theme-canvas-panel)] text-[var(--atax-theme-text)]/70 hover:text-[var(--atax-theme-node-text)]'
            }`}
          >
            {statusKey}
          </button>
        ))}
      </div>

      {/* ATAX Deployments Table */}
      <div className="rounded-sm border border-[var(--atax-theme-node-border)] bg-[var(--atax-theme-canvas-panel)] overflow-x-auto">
        <table className="w-full text-left border-collapse text-xs">
          <thead>
            <tr className="border-b border-[var(--atax-theme-node-border)] text-[11px] uppercase tracking-wider text-[var(--atax-theme-text)]/60">
              <th className="py-2.5 px-3">URL</th>
              <th className="py-2.5 px-3">Status</th>
              <th className="py-2.5 px-3">Heartbeat</th>
              <th className="py-2.5 px-3 text-right">Active</th>
              <th className="py-2.5 px-3 text-right">Total Runs</th>
              <th className="py-2.5 px-3">Last Dispatched</th>
              <th className="py-2.5 px-3">Registered</th>
            </tr>
          </thead>
          <tbody>
            {filteredDeployments.length === 0 ? (
              <tr>
                <td colSpan={7} className="py-8 px-4 text-center text-[var(--atax-theme-text)]/60">
                  No ATAX deployments found for filter "{filter}".
                </td>
              </tr>
            ) : (
              filteredDeployments.map((d: AtaxDeploymentRecord) => {
                const deploymentId = d.deploymentId || d.workerId;
                return (
                  <tr
                    key={deploymentId}
                    className="border-b border-[var(--atax-theme-node-border)]/50 hover:bg-[var(--atax-theme-canvas-panel-strong)]/40"
                  >
                    <td className="py-2.5 px-3 font-mono text-[var(--atax-theme-node-text)]">
                      {d.appUrl.startsWith('https://') ? (
                        <a
                          href={d.appUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex items-center gap-1.5 text-[var(--atax-theme-node-text)] hover:text-[var(--atax-theme-accent)] hover:underline"
                        >
                          <span>{d.appUrl}</span>
                          <ExternalLink className="w-3 h-3 shrink-0 opacity-70" />
                        </a>
                      ) : (
                        <div>{d.appUrl}</div>
                      )}
                      <div className="text-[10px] text-[var(--atax-theme-text)]/50">{deploymentId}</div>
                    </td>
                    <td className="py-2.5 px-3">
                      <span
                        className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-xs border text-[11px] font-medium uppercase ${statusBadgeStyle(
                          d.status,
                          d.eligible
                        )}`}
                      >
                        {d.eligible ? (
                          <CheckCircle2 className="w-3 h-3" />
                        ) : d.status === 'draining' ? (
                          <PauseCircle className="w-3 h-3" />
                        ) : (
                          <Clock className="w-3 h-3" />
                        )}
                        {d.status}
                      </span>
                    </td>
                    <td className="py-2.5 px-3 text-[var(--atax-theme-text)]/80">
                      <div>{formatAge(d.heartbeatAgeSeconds)}</div>
                      <div className="text-[10px] text-[var(--atax-theme-text)]/50">
                        {formatTimestamp(d.lastHeartbeatAt)}
                      </div>
                    </td>
                    <td className="py-2.5 px-3 text-right font-mono font-semibold text-[var(--atax-theme-accent)]">
                      {d.activeInvocations}
                    </td>
                    <td className="py-2.5 px-3 text-right font-mono text-[var(--atax-theme-node-text)]">
                      {d.invocationCount}
                    </td>
                    <td className="py-2.5 px-3 text-[var(--atax-theme-text)]/70">
                      {formatTimestamp(d.lastUsedAt)}
                    </td>
                    <td className="py-2.5 px-3 text-[var(--atax-theme-text)]/70">
                      {formatTimestamp(d.registeredAt)}
                    </td>
                  </tr>
                );
              })
            )}
          </tbody>
        </table>
      </div>

      {/* Recent Work Triggers */}
      <div className="rounded-sm border border-[var(--atax-theme-node-border)] bg-[var(--atax-theme-canvas-panel)] p-4">
        <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-[var(--atax-theme-node-text)] mb-3">
          <Activity className="w-4 h-4 text-[var(--atax-theme-accent)]" />
          Recent Work Triggers ({triggers.length})
        </div>
        {triggers.length === 0 ? (
          <p className="text-xs text-[var(--atax-theme-text)]/60">No Work Triggers recorded yet.</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="border-b border-[var(--atax-theme-node-border)] text-[11px] uppercase tracking-wider text-[var(--atax-theme-text)]/60">
                  <th className="py-2 px-2">Type</th>
                  <th className="py-2 px-2">Status</th>
                  <th className="py-2 px-2">WorkSocket</th>
                  <th className="py-2 px-2">Deployment</th>
                  <th className="py-2 px-2 text-right">Attempts</th>
                  <th className="py-2 px-2">Created</th>
                </tr>
              </thead>
              <tbody>
                {triggers.slice(0, 20).map((t) => (
                  <tr key={t.triggerId} className="border-b border-[var(--atax-theme-node-border)]/40">
                    <td className="py-1.5 px-2 font-mono text-[var(--atax-theme-node-text)]">{t.triggerType}</td>
                    <td className="py-1.5 px-2 uppercase text-[11px]">{t.status}</td>
                    <td className="py-1.5 px-2 font-mono text-[var(--atax-theme-text)]/75">
                      {t.workSocketType && t.workSocketId ? `${t.workSocketType}:${t.workSocketId}` : '—'}
                    </td>
                    <td className="py-1.5 px-2 font-mono text-[11px] text-[var(--atax-theme-text)]/65">
                      {t.claimedDeploymentId || t.claimedWorkerId || t.targetDeploymentId || t.targetWorkerId || '—'}
                    </td>
                    <td className="py-1.5 px-2 text-right font-mono">{t.attemptCount}</td>
                    <td className="py-1.5 px-2 text-[var(--atax-theme-text)]/65">{formatTimestamp(t.createdAt)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
