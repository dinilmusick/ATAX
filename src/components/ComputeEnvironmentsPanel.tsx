import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { AlertTriangle, Cloud, Cpu, Loader2, Monitor, Server } from 'lucide-react';
import type {
  ComputeEnvironmentAccount,
  ComputeUsageSnapshot,
  LocalComputeWorkerRecord,
} from '../types/substrate';
import { PROVIDER_CATALOG } from '../libraries/providerCatalog';
import { useSubstrateEvents } from '../hooks/useSubstrateEvents';
import { matchServiceBrandFromText, ServiceBrandIcon } from './ServiceBrandIcon';

interface ComputeEnvironmentsPanelProps {
  refreshTick?: number;
  onLoadingChange?: (loading: boolean) => void;
}

const COMPUTE_CAPABILITY_IDS = new Set(['compute', 'ci_cd', 'deploy', 'cloud_shell', 'containers']);
const NON_COMPUTE_PROVIDER_IDS = new Set(['gmail', 'meta', 'local_daemon', 'neon', 'supabase', 'turso', 'backblaze_b2', 'tigris', 'firebase']);

export interface ComputeTileUsage {
  percent: number | null;
  state: 'measured' | 'unavailable' | 'offline' | 'unconnected';
}

function finiteNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

export function deduplicateRemoteMachines(workers: LocalComputeWorkerRecord[]): LocalComputeWorkerRecord[] {
  if (!Array.isArray(workers) || workers.length <= 1) return Array.isArray(workers) ? workers : [];
  const byMachine = new Map<string, LocalComputeWorkerRecord>();
  const tsOf = (w: LocalComputeWorkerRecord) => {
    const raw = w.last_heartbeat_at || w.connected_at || '';
    const ms = raw ? Date.parse(raw) : 0;
    return Number.isFinite(ms) ? ms : 0;
  };
  for (const w of workers) {
    const host = String(w.hostname || '').trim().toLowerCase();
    const plat = String(w.platform || '').trim().toLowerCase();
    const arch = String(w.arch || '').trim().toLowerCase();
    const key = host ? `${host}|${plat}|${arch}` : String(w.worker_id || '');
    if (!key) continue;
    const prev = byMachine.get(key);
    if (!prev) {
      byMachine.set(key, w);
      continue;
    }
    const candOnline = Boolean(w.online);
    const prevOnline = Boolean(prev.online);
    if ((candOnline && !prevOnline) || (candOnline === prevOnline && tsOf(w) > tsOf(prev))) {
      byMachine.set(key, w);
    }
  }
  return Array.from(byMachine.values());
}

export function computeRemoteMachineUsage(worker: LocalComputeWorkerRecord): ComputeTileUsage {
  if (!worker.online) {
    return { percent: null, state: 'offline' };
  }
  const status = String(worker.status || '').trim().toLowerCase();
  const isBusy = status === 'busy' || Boolean(worker.current_job_id);
  return { percent: isBusy ? 100 : 0, state: 'measured' };
}

/** @deprecated Use computeRemoteMachineUsage. */
export const computeLocalWorkerUsage = computeRemoteMachineUsage;

export function computeCloudAccountUsage(account: ComputeEnvironmentAccount): ComputeTileUsage {
  const snapshots = Object.values(account.usageSnapshots || {}) as ComputeUsageSnapshot[];
  for (const snapshot of snapshots) {
    const total = finiteNumber(snapshot?.quota_total);
    const used = finiteNumber(snapshot?.quota_used);
    const remaining = finiteNumber(snapshot?.quota_remaining);
    if (total !== null && total > 0) {
      if (used !== null) {
        return {
          percent: Math.max(0, Math.min(100, Math.round((used / total) * 100))),
          state: 'measured',
        };
      }
      if (remaining !== null) {
        return {
          percent: Math.max(0, Math.min(100, Math.round(((total - remaining) / total) * 100))),
          state: 'measured',
        };
      }
    }
    const rlLimit = finiteNumber(snapshot?.rate_limit_limit);
    const rlRemaining = finiteNumber(snapshot?.rate_limit_remaining);
    if (rlLimit !== null && rlLimit > 0 && rlRemaining !== null) {
      return {
        percent: Math.max(0, Math.min(100, Math.round(((rlLimit - rlRemaining) / rlLimit) * 100))),
        state: 'measured',
      };
    }
  }
  return { percent: null, state: 'unavailable' };
}

function usageBarColor(usage: ComputeTileUsage): string {
  if (usage.state === 'offline' || usage.state === 'unconnected' || usage.percent === null) {
    return 'bg-[#89776B]';
  }
  if (usage.percent >= 90) return 'bg-[#C83214]';
  if (usage.percent >= 75) return 'bg-[#E09F3E]';
  return 'bg-[#6CC48E]';
}

function ComputeUsageBar({ usage, label }: { usage: ComputeTileUsage; label: string }) {
  const widthPct = usage.percent !== null ? usage.percent : 0;
  return (
    <div
      role="progressbar"
      aria-label={`${label} usage`}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={usage.percent !== null ? usage.percent : undefined}
      aria-valuetext={usage.percent !== null ? `${usage.percent}%` : usage.state}
      data-usage-state={usage.state}
      className="h-1.5 w-full bg-[var(--atax-theme-canvas)] border border-[var(--atax-theme-node-border)] overflow-hidden rounded-xs"
    >
      <div
        className={`h-full transition-all ${usageBarColor(usage)}`}
        style={{ width: `${widthPct}%` }}
      />
    </div>
  );
}

function ComputeProviderIcon({ providerId, fallback }: { providerId: string; fallback: 'cloud' | 'server' }) {
  const matched = matchServiceBrandFromText(providerId);
  if (matched) {
    return <ServiceBrandIcon providerId={matched} className="w-6 h-6 shrink-0 text-[var(--atax-theme-node-text)]" />;
  }
  if (fallback === 'cloud') {
    return <Cloud className="w-6 h-6 shrink-0 text-[var(--atax-theme-accent)]" />;
  }
  return <Server className="w-6 h-6 shrink-0 text-[var(--atax-theme-text-muted)]" />;
}

export function ComputeEnvironmentsPanel({ refreshTick = 0, onLoadingChange }: ComputeEnvironmentsPanelProps) {
  const [remoteMachines, setRemoteMachines] = useState<LocalComputeWorkerRecord[]>([]);
  const [accounts, setAccounts] = useState<ComputeEnvironmentAccount[]>([]);
  const [snapshotError, setSnapshotError] = useState<string | null>(null);
  const [remoteError, setRemoteError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  const load = useCallback(async () => {
    setLoading(true);
    onLoadingChange?.(true);
    const [remoteResult, snapshotResult] = await Promise.allSettled([
      fetch('/api/substrate/remote-compute-environments', { cache: 'no-store' }),
      fetch('/api/substrate/compute-environments', { cache: 'no-store' }),
    ]);
    if (remoteResult.status === 'fulfilled') {
      try {
        const payload = await remoteResult.value.json();
        if (!remoteResult.value.ok) {
          setRemoteMachines([]);
          setRemoteError(payload?.error || `ATAX Remote query failed (HTTP ${remoteResult.value.status})`);
        } else if (Array.isArray(payload?.workers)) {
          setRemoteMachines(deduplicateRemoteMachines(payload.workers));
          setRemoteError(null);
        } else {
          setRemoteMachines([]);
          setRemoteError(payload?.error || 'ATAX Remote registry unavailable.');
        }
      } catch {
        setRemoteMachines([]);
        setRemoteError('ATAX Remote registry returned an invalid response.');
      }
    } else {
      setRemoteMachines([]);
      setRemoteError('ATAX Remote registry unavailable.');
    }
    if (snapshotResult.status === 'fulfilled') {
      try {
        const payload = await snapshotResult.value.json();
        if (!snapshotResult.value.ok) {
          setAccounts([]);
          setSnapshotError(payload?.error || `Compute environment query failed (HTTP ${snapshotResult.value.status})`);
        } else {
          setAccounts(Array.isArray(payload?.accounts) ? payload.accounts.filter((a: ComputeEnvironmentAccount) => !NON_COMPUTE_PROVIDER_IDS.has(a.provider)) : []);
          setSnapshotError(null);
        }
      } catch {
        setAccounts([]);
        setSnapshotError('Compute environment snapshot returned an invalid response.');
      }
    } else {
      setAccounts([]);
      setSnapshotError('Compute environment snapshot unavailable.');
    }
    setLoading(false);
    onLoadingChange?.(false);
  }, [onLoadingChange]);

  useEffect(() => {
    void load();
  }, [load, refreshTick]);

  useSubstrateEvents({
    tables: ['atax_local_workers'],
    onEvent: () => {
      void load();
    },
  });

  const connectedProviderIds = useMemo(
    () => new Set(accounts.map((a) => a.provider)),
    [accounts]
  );

  const supportedUnconnected = useMemo(
    () =>
      PROVIDER_CATALOG.filter(
        (p) =>
          !NON_COMPUTE_PROVIDER_IDS.has(p.id) &&
          !connectedProviderIds.has(p.id) &&
          p.capabilities.some((cap) => COMPUTE_CAPABILITY_IDS.has(cap))
      ),
    [connectedProviderIds]
  );

  const enabledAccounts = accounts.filter((a) => a.enabled);
  const onlineRemoteMachines = remoteMachines.filter((w) => w.online);

  const renderRemoteMachineCard = (worker: LocalComputeWorkerRecord, index: number) => {
    const workerId = worker.worker_id || worker.hostname || `atax-remote-${index}`;
    const title = worker.hostname || workerId;
    const usage = computeRemoteMachineUsage(worker);
    return (
      <div
        key={workerId}
        data-testid={`atax-remote-machine-${workerId}`}
        data-online={worker.online ? 'true' : 'false'}
        className={`h-[88px] rounded-sm border bg-[var(--atax-theme-canvas-panel-strong)] p-3 flex flex-col justify-between gap-2 transition-colors ${
          worker.online
            ? 'border-[var(--atax-theme-node-border)] hover:border-[var(--atax-theme-accent)]'
            : 'border-[var(--atax-theme-node-border)]/60 opacity-65'
        }`}
      >
        <div className="flex items-center gap-2.5 min-w-0">
          <Monitor
            className={`w-6 h-6 shrink-0 ${
              worker.online ? 'text-[var(--atax-theme-accent)]' : 'text-[var(--atax-theme-text-muted)]'
            }`}
          />
          <div className="text-xs font-semibold text-[var(--atax-theme-node-text)] truncate">
            {title}
          </div>
        </div>
        <ComputeUsageBar usage={usage} label={title} />
      </div>
    );
  };

  const renderCloudAccountCard = (account: ComputeEnvironmentAccount) => {
    const key = `${account.provider}:${account.alias}`;
    const usage = computeCloudAccountUsage(account);
    return (
      <div
        key={key}
        data-testid={`cloud-compute-account-${key}`}
        className="h-[88px] rounded-sm border border-[var(--atax-theme-node-border)] hover:border-[var(--atax-theme-accent)] bg-[var(--atax-theme-canvas-panel-strong)] p-3 flex flex-col justify-between gap-2 transition-colors"
      >
        <div className="flex items-center gap-2.5 min-w-0">
          <ComputeProviderIcon providerId={account.provider} fallback="cloud" />
          <div className="text-xs font-semibold text-[var(--atax-theme-node-text)] truncate">
            {account.providerLabel}
          </div>
        </div>
        <ComputeUsageBar usage={usage} label={account.providerLabel} />
      </div>
    );
  };

  const renderUnconnectedCard = (entry: (typeof PROVIDER_CATALOG)[number]) => (
    <div
      key={entry.id}
      data-testid={`unconnected-compute-provider-${entry.id}`}
      className="h-[88px] rounded-sm border border-dashed border-[var(--atax-theme-node-border)]/70 bg-[var(--atax-theme-canvas)] p-3 flex flex-col justify-between gap-2 opacity-75"
    >
      <div className="flex items-center gap-2.5 min-w-0">
        <ComputeProviderIcon providerId={entry.id} fallback="server" />
        <div className="text-xs font-semibold text-[var(--atax-theme-text-muted)] truncate">
          {entry.label}
        </div>
      </div>
      <ComputeUsageBar usage={{ percent: null, state: 'unconnected' }} label={entry.label} />
    </div>
  );

  return (
    <section data-theme-surface="section" data-testid="compute-environments-panel" className="border border-[var(--atax-theme-node-border)] bg-[var(--atax-theme-canvas-panel)] rounded-sm overflow-hidden">
      <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 border-b border-[var(--atax-theme-node-border)]">
        <div>
          <h3 className="atax-text-h3 text-[var(--atax-theme-node-text)]">Connected Compute & ATAX Remote</h3>
          <p className="atax-text-small font-mono text-[var(--atax-theme-text-muted)] mt-0.5">
            {onlineRemoteMachines.length} ATAX Remote{onlineRemoteMachines.length === 1 ? '' : 's'} online ·{' '}
            {enabledAccounts.length} connected cloud/CI account{enabledAccounts.length === 1 ? '' : 's'}
          </p>
        </div>
        <div className="flex items-center gap-2.5">
          {loading && <Loader2 className="w-4 h-4 text-[var(--atax-theme-accent)] animate-spin" />}
          <Cpu className="w-4 h-4 text-[var(--atax-theme-accent)]" />
        </div>
      </div>

      <div className="p-3 space-y-3">
        {remoteError && (
          <div role="alert" className="flex items-center gap-2 text-[11px] font-mono text-[#F2A28F]">
            <AlertTriangle className="w-3.5 h-3.5" /> {remoteError}
          </div>
        )}
        {snapshotError && (
          <div role="alert" className="flex items-center gap-2 text-[11px] font-mono text-[#F2A28F]">
            <AlertTriangle className="w-3.5 h-3.5" /> {snapshotError}
          </div>
        )}

        <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 gap-2.5">
          {remoteMachines.map((worker, index) => renderRemoteMachineCard(worker, index))}
          {accounts.map((account) => renderCloudAccountCard(account))}
          {supportedUnconnected.map((entry) => renderUnconnectedCard(entry))}
        </div>

        {!loading && remoteMachines.length === 0 && accounts.length === 0 && supportedUnconnected.length === 0 && (
          <div className="p-6 text-center text-xs text-[var(--atax-theme-text-muted)]">
            No compute environments registered. Enroll a ATAX Remote or connect a provider account in Settings.
          </div>
        )}
      </div>
    </section>
  );
}
