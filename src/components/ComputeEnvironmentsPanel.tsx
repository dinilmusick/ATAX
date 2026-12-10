import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { AlertTriangle, Cloud, Cpu, Loader2, Monitor, Server } from 'lucide-react';
import { DndTileGrid, SortableTile } from './DndTileGrid';
import type {
  ComputeEnvironmentAccount,
  ComputeUsageSnapshot,
  LocalComputeWorkerRecord,
} from '../types/substrate';
import { PROVIDER_CATALOG } from '../libraries/providerCatalog';

interface ComputeEnvironmentsPanelProps {
  refreshTick?: number;
  onLoadingChange?: (loading: boolean) => void;
}

const COMPUTE_CAPABILITY_IDS = new Set(['compute', 'ci_cd', 'deploy', 'cloud_shell', 'containers']);
const NON_COMPUTE_PROVIDER_IDS = new Set(['gmail', 'local_daemon', 'neon', 'supabase']);

interface QuotaReading {
  capability: string;
  used: number | null;
  total: number | null;
  remaining: number | null;
  unit: string;
  observedAt: string | null;
  confidence: string | null;
  note: string | null;
  rateLimitNote: string | null;
}

function formatWhen(value: string | null): string {
  if (!value) return '—';
  const ms = Date.parse(value);
  if (Number.isNaN(ms)) return value;
  return new Date(ms).toLocaleString();
}

function formatHeartbeatAge(seconds: number | null): string {
  if (seconds === null || !Number.isFinite(seconds)) return 'unknown';
  if (seconds < 60) return `${seconds}s ago`;
  const mins = Math.floor(seconds / 60);
  if (mins < 60) return `${mins}m ago`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs}h ${mins % 60}m ago`;
  return `${Math.floor(hrs / 24)}d ago`;
}

function formatQuotaValue(value: number | null): string {
  if (value === null || !Number.isFinite(value)) return '—';
  if (Math.abs(value) >= 1_000_000) return `${(value / 1_000_000).toFixed(1)}m`;
  if (Math.abs(value) >= 1_000) return `${(value / 1_000).toFixed(1)}k`;
  return String(Math.round(value * 100) / 100);
}

function readQuota(account: ComputeEnvironmentAccount): QuotaReading | null {
  const entries = Object.entries(account.usageSnapshots || {});
  if (entries.length === 0) return null;
  const [capability, snapshot] = entries[0] as [string, ComputeUsageSnapshot];
  const num = (v: unknown): number | null =>
    typeof v === 'number' && Number.isFinite(v) ? v : null;
  const rateLimitRemaining = num(snapshot.rate_limit_remaining);
  const rateLimitLimit = num(snapshot.rate_limit_limit);
  const rateLimitNote = rateLimitRemaining !== null
    ? `rate limit ${formatQuotaValue(rateLimitRemaining)}/${formatQuotaValue(rateLimitLimit ?? 0)}`
    : null;
  return {
    capability,
    used: num(snapshot.quota_used),
    total: num(snapshot.quota_total),
    remaining: num(snapshot.quota_remaining),
    unit: snapshot.unit || account.quotaUnit || 'units',
    observedAt: snapshot.observed_at || account.lastObservedAt || null,
    confidence: snapshot.confidence ?? null,
    note: snapshot.note ?? null,
    rateLimitNote,
  };
}

function QuotaMeter({ reading }: { reading: QuotaReading }) {
  const hasBudget = reading.total !== null && reading.total > 0;
  const ratio = hasBudget && reading.used !== null
    ? Math.max(0, Math.min(100, Math.round((reading.used / (reading.total as number)) * 100)))
    : null;
  return (
    <div className="space-y-1 min-w-0" data-testid="compute-quota-reading">
      {hasBudget ? (
        <>
          <div className="flex items-center justify-between gap-2 text-[10px] font-mono text-[#CBBFB2]">
            <span className="truncate">
              {formatQuotaValue(reading.used)} / {formatQuotaValue(reading.total)} {reading.unit}
            </span>
            <span>{reading.remaining !== null ? `${formatQuotaValue(reading.remaining)} left` : `${ratio}% used`}</span>
          </div>
          <div className="h-1.5 bg-[#120C0A] border border-[#4A362D] overflow-hidden">
            <div
              className={`h-full ${ratio !== null && ratio >= 90 ? 'bg-[#C83214]' : ratio !== null && ratio >= 75 ? 'bg-[#E09F3E]' : 'bg-[#6CC48E]'}`}
              style={{ width: `${ratio ?? 0}%` }}
            />
          </div>
        </>
      ) : reading.remaining !== null || reading.used !== null ? (
        <div className="text-[10px] font-mono text-[#CBBFB2]">
          observed {formatQuotaValue(reading.used ?? reading.remaining)} {reading.unit} · no live plan total exposed
        </div>
      ) : (
        <div className="text-[10px] font-mono text-[#806E62]">
          No live remaining balance exposed by this provider
        </div>
      )}
      <div className="flex flex-wrap gap-x-3 text-[9px] font-mono text-[#89776B]">
        {reading.rateLimitNote && <span>{reading.rateLimitNote}</span>}
        <span>observed {formatWhen(reading.observedAt)}</span>
        {reading.confidence && <span>confidence {reading.confidence}</span>}
      </div>
    </div>
  );
}

export function ComputeEnvironmentsPanel({ refreshTick = 0, onLoadingChange }: ComputeEnvironmentsPanelProps) {
  const [localWorkers, setLocalWorkers] = useState<LocalComputeWorkerRecord[]>([]);
  const [accounts, setAccounts] = useState<ComputeEnvironmentAccount[]>([]);
  const [snapshotError, setSnapshotError] = useState<string | null>(null);
  const [localError, setLocalError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshingKeys, setRefreshingKeys] = useState<Set<string>>(new Set());

  const load = useCallback(async () => {
    setLoading(true);
    onLoadingChange?.(true);
    const [localResult, snapshotResult] = await Promise.allSettled([
      fetch('/api/local-workers', { cache: 'no-store' }),
      fetch('/api/substrate/compute-environments', { cache: 'no-store' }),
    ]);
    if (localResult.status === 'fulfilled') {
      try {
        const payload = await localResult.value.json();
        setLocalWorkers(Array.isArray(payload?.workers) ? payload.workers : []);
        setLocalError(payload?.workers ? null : 'Local worker registry unavailable.');
      } catch {
        setLocalWorkers([]);
        setLocalError('Local worker registry returned an invalid response.');
      }
    } else {
      setLocalWorkers([]);
      setLocalError('Local worker registry unavailable.');
    }
    if (snapshotResult.status === 'fulfilled') {
      try {
        const payload = await snapshotResult.value.json();
        if (!snapshotResult.value.ok) {
          setAccounts([]);
          setSnapshotError(payload?.error || `Compute environment query failed (HTTP ${snapshotResult.value.status})`);
        } else {
          setAccounts(Array.isArray(payload?.accounts) ? payload.accounts : []);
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

  const refreshAccountUsage = useCallback(async (account: ComputeEnvironmentAccount) => {
    const key = `${account.provider}:${account.alias}`;
    setRefreshingKeys((prev) => new Set(prev).add(key));
    try {
      await fetch(
        `/api/settings/providers/${encodeURIComponent(account.provider)}/${encodeURIComponent(account.alias)}/usage`,
        { cache: 'no-store' }
      );
    } catch {
      // Re-snapshot regardless; per-account errors surface as stale timestamps
    }
    await load();
    setRefreshingKeys((prev) => {
      const next = new Set(prev);
      next.delete(key);
      return next;
    });
  }, [load]);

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
  const onlineLocalWorkers = localWorkers.filter((w) => w.online);

  const [tileOrder, setTileOrder] = useState<string[]>([]);

  const tileItems = useMemo(() => {
    const local = localWorkers.map((worker, index) => ({
      id: `local:${worker.worker_id || worker.hostname || index}`,
      title: worker.hostname || worker.worker_id || `Local environment ${index + 1}`,
      icon: Monitor,
      ratio: worker.online ? (worker.status === 'busy' ? 100 : 0) : 0,
      available: worker.online,
    }));
    const cloud = accounts.map((account) => {
      const reading = readQuota(account);
      const ratio = reading?.total && reading.total > 0 && reading.used !== null
        ? Math.max(0, Math.min(100, Math.round((reading.used / reading.total) * 100)))
        : 0;
      return {
        id: `cloud:${account.provider}:${account.alias}`,
        title: account.providerLabel,
        icon: Cloud,
        ratio,
        available: account.enabled,
      };
    });
    const unconnected = supportedUnconnected.map((entry) => ({
      id: `provider:${entry.id}`,
      title: entry.label,
      icon: Server,
      ratio: 0,
      available: false,
    }));
    return [...local, ...cloud, ...unconnected];
  }, [accounts, localWorkers, supportedUnconnected]);

  const orderedTileItems = useMemo(() => {
    if (!tileOrder.length) return tileItems;
    const rank = new Map(tileOrder.map((id, index) => [id, index]));
    return [...tileItems].sort((a, b) => (rank.get(a.id) ?? 99999) - (rank.get(b.id) ?? 99999));
  }, [tileItems, tileOrder]);

  return (
    <section data-theme-surface="section" data-testid="compute-environments-panel" className="border border-[#3B2A23] bg-[#1B120F] rounded-sm overflow-hidden">
      <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 border-b border-[#382821]">
        <div>
          <h3 className="atax-text-h3 text-[#F7F3EC]">Compute Environments & Work Sockets</h3>
          <p className="atax-text-small font-mono text-[#89776B] mt-0.5">
            {onlineLocalWorkers.length} local worker{onlineLocalWorkers.length === 1 ? '' : 's'} online ·{' '}
            {enabledAccounts.length} connected cloud/CI account{enabledAccounts.length === 1 ? '' : 's'} · cached quotas
          </p>
        </div>
        <div className="flex items-center gap-2">
          {loading && <Loader2 className="w-4 h-4 text-[#DF6B3B] animate-spin" />}
          <Cpu className="w-4 h-4 text-[#DF6B3B]" />
        </div>
      </div>

      <div className="p-3 space-y-3">
        {localError && (
          <div role="alert" className="flex items-center gap-2 text-[11px] font-mono text-[#F2A28F]">
            <AlertTriangle className="w-3.5 h-3.5" /> {localError}
          </div>
        )}
        {snapshotError && (
          <div role="alert" className="flex items-center gap-2 text-[11px] font-mono text-[#F2A28F]">
            <AlertTriangle className="w-3.5 h-3.5" /> {snapshotError}
          </div>
        )}

        <DndTileGrid
          items={orderedTileItems}
          onReorder={setTileOrder}
          ariaLabel="Compute environment tiles"
          gridClassName="grid grid-cols-2 md:grid-cols-3 xl:grid-cols-4 gap-3"
          renderTile={(item) => {
            const Icon = item.icon;
            return (
              <SortableTile
                key={item.id}
                id={item.id}
                title={item.title}
                ariaLabel={`${item.title}, ${item.ratio}% usage`}
                className="text-[var(--atax-theme-node-text)] border-[var(--atax-theme-node-border)] hover:border-[var(--atax-theme-accent)]"
                body={
                  <div className="flex h-full w-full flex-col justify-center gap-2 px-3 py-3">
                    <div className="flex items-center gap-2 min-w-0">
                      <Icon className="w-4 h-4 shrink-0 text-[var(--atax-theme-accent)]" />
                      <div className="truncate text-xs font-semibold">{item.title}</div>
                    </div>
                    <div className="h-1.5 w-full overflow-hidden rounded-full bg-[#120C0A] border border-[#4A362D]" aria-hidden="true">
                      <div
                        className="h-full bg-[var(--atax-theme-accent)]"
                        style={{ width: `${item.ratio}%` }}
                      />
                    </div>
                  </div>
                }
              />
            );
          }}
        />

        {!loading && localWorkers.length === 0 && accounts.length === 0 && supportedUnconnected.length === 0 && (
          <div className="p-6 text-center text-xs text-[#89776B]">
            No compute environments registered. Enroll a local worker or connect a provider account in Settings.
          </div>
        )}
      </div>
    </section>
  );
}
