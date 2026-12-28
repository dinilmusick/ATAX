import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  CheckCircle2,
  Clock,
  ExternalLink,
  PauseCircle,
  Scale,
  Server,
} from 'lucide-react';
import type { ActiveAtaxDeploymentsSubstrateResponse, AtaxDeploymentRecord } from '../types/substrate';
import { useSubstrateEvents } from '../hooks/useSubstrateEvents';
import {
  ConstellationTileGrid,
  type ConstellationMenuGroup,
  type ConstellationMenuItem,
} from './ConstellationTileGrid';
import { shortConstellationLabel } from '../utils/constellationLayout';
import { BaseTransparentWidget } from './ui/BaseTransparentWidget';

interface ActiveAtaxDeploymentsViewProps {
  refreshTick: number;
  onLoadingChange?: (loading: boolean) => void;
  overlayTopOffsetPx?: number;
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

function formatPercent(fraction: number | undefined): string {
  if (typeof fraction !== 'number' || !Number.isFinite(fraction)) return '—';
  return `${Math.round(fraction * 100)}%`;
}

function formatDuration(ms: number | null | undefined): string {
  if (typeof ms !== 'number' || !Number.isFinite(ms)) return '—';
  if (ms < 1000) return `${Math.round(ms)}ms`;
  return `${(ms / 1000).toFixed(2)}s`;
}

export function ActiveAtaxDeploymentsView({
  refreshTick,
  onLoadingChange,
  overlayTopOffsetPx = 74,
}: ActiveAtaxDeploymentsViewProps) {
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
  const fleetBalance = data?.fleetBalance;

  const counts = useMemo(() => {
    let eligible = 0;
    let stale = 0;
    let activeInvocations = 0;
    let totalInvocations = 0;
    for (const d of deployments) {
      if (d.eligible) eligible += 1;
      if (d.status === 'stale' || d.status === 'disabled' || d.status === 'draining') stale += 1;
      activeInvocations += d.activeInvocations;
      totalInvocations += d.invocationCount;
    }
    return { eligible, stale, activeInvocations, totalInvocations };
  }, [deployments]);

  const filteredDeployments = useMemo(() => {
    if (filter === 'all') return deployments;
    return deployments.filter((d) => d.status === filter);
  }, [deployments, filter]);

  const groups: ConstellationMenuGroup[] = useMemo(() => {
    const depItems: ConstellationMenuItem[] = filteredDeployments.map((d: AtaxDeploymentRecord) => {
      const deploymentId = d.deploymentId || d.workerId;
      const maxConc = d.maxConcurrency ?? 1;
      const weight = d.dispatchWeight ?? 1;
      const winInv = d.usageWindowInvocations ?? 0;
      const winUnits = d.usageWindowUnits ?? 0;
      const caps = d.capabilities ?? [];
      const icon = d.eligible ? (
        <CheckCircle2 className="w-5 h-5" aria-hidden="true" />
      ) : d.status === 'draining' ? (
        <PauseCircle className="w-5 h-5" aria-hidden="true" />
      ) : (
        <Server className="w-5 h-5" aria-hidden="true" />
      );
      return {
        id: `dep-${deploymentId}`,
        title: d.appUrl,
        shortLabel: shortConstellationLabel(d.region || deploymentId, 14),
        subtitle: `${d.status} · ${formatAge(d.heartbeatAgeSeconds)}`,
        description: `Concurrency ${d.activeInvocations}/${maxConc} · 24h: ${winInv} runs / ${winUnits}u`,
        statusLabel: d.status,
        meta: `Score ${typeof d.balanceScore === 'number' ? d.balanceScore.toFixed(2) : '—'} · Total ${d.invocationCount}`,
        icon,
        overlaySubtitle: `${d.status.toUpperCase()} · ${deploymentId}`,
        overlayContent: (
          <div className="flex flex-col gap-3 text-xs font-mono">
            {d.appUrl.startsWith('https://') && (
              <a
                href={d.appUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1.5 text-sky-300 hover:underline break-all"
              >
                <ExternalLink className="w-3.5 h-3.5 shrink-0" />
                {d.appUrl}
              </a>
            )}
            <div className="grid grid-cols-2 gap-2 text-[11px] border-t border-white/[0.1] pt-3">
              <div><span className="text-white/50">Heartbeat:</span> {formatAge(d.heartbeatAgeSeconds)}</div>
              <div><span className="text-white/50">Weight:</span> {weight}</div>
              <div><span className="text-white/50">Concurrency:</span> {d.activeInvocations}/{maxConc}</div>
              <div><span className="text-white/50">Cap Share:</span> {formatPercent(d.capacityShare)}</div>
              <div><span className="text-white/50">24h Runs:</span> {winInv} / {winUnits}u</div>
              <div><span className="text-white/50">Obs Share:</span> {formatPercent(d.observedShare)}</div>
              <div><span className="text-white/50">Last Duration:</span> {formatDuration(d.lastDurationMs)}</div>
              <div><span className="text-white/50">Balance Score:</span> {typeof d.balanceScore === 'number' ? d.balanceScore.toFixed(2) : '—'}</div>
              <div className="col-span-2"><span className="text-white/50">Last Heartbeat:</span> {formatTimestamp(d.lastHeartbeatAt)}</div>
              <div className="col-span-2"><span className="text-white/50">Last Dispatched:</span> {formatTimestamp(d.lastAssignmentAt || d.lastUsedAt)}</div>
            </div>
            {caps.length > 0 && (
              <div className="flex flex-wrap gap-1 border-t border-white/[0.08] pt-2">
                {caps.map((cap) => (
                  <span key={cap} className="text-[10px] text-white/70">#{cap}</span>
                ))}
              </div>
            )}
          </div>
        ),
      };
    });

    const balanceItems: ConstellationMenuItem[] = fleetBalance
      ? [
          {
            id: 'fleet-balance-core',
            title: 'Fleet Usage Balance',
            shortLabel: 'Balance',
            subtitle: fleetBalance.status,
            description: `Fairness ${formatPercent(fleetBalance.jainFairnessIndex)} · Concurrency ${fleetBalance.totalActiveInvocations}/${fleetBalance.totalMaxConcurrency}`,
            statusLabel: fleetBalance.status,
            meta: `${fleetBalance.totalWindowInvocations} runs / ${fleetBalance.totalWindowUnits}u`,
            icon: <Scale className="w-5 h-5" aria-hidden="true" />,
            overlayContent: (
              <div className="grid grid-cols-2 gap-3 text-xs font-mono">
                <div><div className="text-[10px] text-white/50 uppercase">Fairness Index</div><div className="text-white font-semibold">{formatPercent(fleetBalance.jainFairnessIndex)}</div></div>
                <div><div className="text-[10px] text-white/50 uppercase">Utilization</div><div className="text-white font-semibold">{formatPercent(fleetBalance.fleetConcurrencyUtilization)}</div></div>
                <div><div className="text-[10px] text-white/50 uppercase">24h Runs / Units</div><div className="text-white font-semibold">{fleetBalance.totalWindowInvocations} / {fleetBalance.totalWindowUnits}</div></div>
                <div><div className="text-[10px] text-white/50 uppercase">Max Share Drift</div><div className="text-white font-semibold">{formatPercent(fleetBalance.maxShareDeviation)}</div></div>
                <div className="col-span-2"><div className="text-[10px] text-white/50 uppercase">Imbalance Ratio</div><div className="text-white font-semibold">{fleetBalance.imbalanceRatio !== null ? `${fleetBalance.imbalanceRatio.toFixed(2)}x` : 'unbalanced'}</div></div>
              </div>
            ),
          },
        ]
      : [];

    const triggerItems: ConstellationMenuItem[] = triggers.slice(0, 20).map((t) => ({
      id: `trigger-${t.triggerId}`,
      title: t.triggerType,
      shortLabel: shortConstellationLabel(t.triggerType, 14),
      subtitle: t.status,
      description: t.workSocketType && t.workSocketId ? `${t.workSocketType}:${t.workSocketId}` : 'No WorkSocket attached',
      statusLabel: t.status,
      meta: `${t.attemptCount} attempts`,
      icon: <Activity className="w-5 h-5" aria-hidden="true" />,
      overlayContent: (
        <div className="flex flex-col gap-2 text-xs font-mono">
          <div><span className="text-white/50">Status:</span> <span className="uppercase">{t.status}</span></div>
          <div><span className="text-white/50">WorkSocket:</span> {t.workSocketType && t.workSocketId ? `${t.workSocketType}:${t.workSocketId}` : '—'}</div>
          <div><span className="text-white/50">Deployment:</span> {t.claimedDeploymentId || t.claimedWorkerId || t.targetDeploymentId || t.targetWorkerId || '—'}</div>
          <div><span className="text-white/50">Attempts:</span> {t.attemptCount}</div>
          <div><span className="text-white/50">Created:</span> {formatTimestamp(t.createdAt)}</div>
        </div>
      ),
    }));

    return [
      { id: 'dep-nodes', label: 'Deployments', subtitle: `Registered: ${deployments.length} · Eligible: ${counts.eligible}`, motif: 'orbit', tone: 'primary', items: depItems },
      ...(balanceItems.length > 0 ? [{ id: 'dep-balance', label: 'Fleet Balance', subtitle: '24h capacity-weighted usage telemetry', motif: 'cluster' as const, tone: 'secondary' as const, items: balanceItems }] : []),
      { id: 'dep-triggers', label: 'Recent Triggers', subtitle: `${triggers.length} work triggers recorded`, motif: 'flow', tone: 'accent', items: triggerItems },
    ];
  }, [filteredDeployments, fleetBalance, triggers, deployments.length, counts.eligible]);

  const floatingNotices = (
    <div className="flex flex-col gap-2 w-full">
      <BaseTransparentWidget variant="notice" className="px-3 py-2 flex flex-wrap items-center gap-2 text-[10px] font-mono">
        <span className={realtimeConnected ? 'text-emerald-300' : 'text-amber-300'}>
          {realtimeConnected ? '● Live' : '● Connecting'}
        </span>
        <span className="text-white/35">·</span>
        <span className="text-white/80">{deployments.length} registered</span>
        <span className="text-white/35">·</span>
        <span className="text-emerald-300">{counts.eligible} eligible</span>
        <span className="text-white/35">·</span>
        <span className="text-amber-300">{counts.stale} inactive</span>
        <span className="text-white/35">·</span>
        <span className="text-white/70">{counts.activeInvocations} active runs</span>
      </BaseTransparentWidget>
      {error && (
        <BaseTransparentWidget variant="notice" role="alert" className="px-3 py-2 text-[11px] font-mono text-rose-200 flex items-center gap-2">
          <AlertTriangle className="w-3.5 h-3.5 shrink-0 text-rose-300" />
          <span>{error}</span>
        </BaseTransparentWidget>
      )}
    </div>
  );

  return (
    <div className="relative h-full w-full">
      <ConstellationTileGrid
        fullScreen
        overlayTopOffsetPx={overlayTopOffsetPx}
        groups={groups}
        ariaLabel="Active Deployments Constellation Menu"
        canvasTitle="Deployments"
        canvasSubtitle="Click to center · Double-click for metrics & details"
        canvasTestId="deployments-constellation-canvas"
        floatingNotices={floatingNotices}
        headerActions={
          <div className="flex items-center gap-2">
            {(['all', 'active', 'stale', 'draining', 'disabled'] as const).map((statusKey) => (
              <button
                key={statusKey}
                type="button"
                onClick={() => setFilter(statusKey)}
                className={`text-[10px] font-sans uppercase tracking-[0.08em] px-1 py-0.5 border-b cursor-pointer ${
                  filter === statusKey
                    ? 'border-[var(--atax-theme-accent)] text-white font-semibold'
                    : 'border-transparent text-white/50 hover:text-white/85'
                }`}
              >
                {statusKey}
              </button>
            ))}
          </div>
        }
        emptyText="No ATAX deployments match this filter."
      />
    </div>
  );
}
