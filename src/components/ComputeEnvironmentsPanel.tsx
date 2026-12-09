import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { AlertTriangle, Cloud, Cpu, Loader2, Monitor, RefreshCw, Server } from 'lucide-react';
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

  const renderLocalWorkerCard = (worker: LocalComputeWorkerRecord, index: number) => {
    const workerId = worker.worker_id || worker.hostname || `local-worker-${index}`;
    return (
      <div
        key={workerId}
        data-testid={`local-compute-worker-${workerId}`}
        className="border border-[#3B2A23] bg-[#1B120F] rounded-sm p-3 space-y-2"
      >
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            <Monitor className="w-4 h-4 text-[#DF6B3B] shrink-0" />
            <div className="min-w-0">
              <div className="text-xs font-semibold text-[#F7F3EC] truncate">{worker.hostname || workerId}</div>
              <div className="text-[9px] font-mono text-[#89776B] truncate">{workerId}</div>
            </div>
          </div>
          <span
            className={`text-[9px] font-mono uppercase px-1.5 py-0.5 border rounded-sm ${
              worker.online
                ? 'text-[#9BE2B2] border-[#3F5A48] bg-[#16211B]'
                : 'text-[#F2A28F] border-[#5A3A31] bg-[#241310]'
            }`}
          >
            {worker.online ? (worker.status === 'busy' ? 'busy' : 'online · idle') : 'offline'}
          </span>
        </div>
        <div className="flex flex-wrap gap-1">
          {(worker.platform || worker.arch) && (
            <span className="text-[9px] font-mono border border-[#4A362D] px-1 py-0.5 text-[#CBBFB2]">
              {[worker.platform, worker.arch].filter(Boolean).join('/')}
            </span>
          )}
          {(worker.capabilities || []).map((cap) => (
            <span key={cap} className="text-[9px] font-mono border border-[#4A362D] px-1 py-0.5 text-[#CBBFB2]">
              {cap}
            </span>
          ))}
        </div>
        <div className="text-[9px] font-mono text-[#806E62]">
          heartbeat {formatHeartbeatAge(worker.heartbeat_age_seconds ?? null)} · {formatWhen(worker.last_heartbeat_at || null)}
        </div>
      </div>
    );
  };

  const renderCloudAccountCard = (account: ComputeEnvironmentAccount) => {
    const key = `${account.provider}:${account.alias}`;
    const reading = readQuota(account);
    return (
      <div
        key={key}
        data-testid={`cloud-compute-account-${key}`}
        className="border border-[#3B2A23] bg-[#1B120F] rounded-sm p-3 space-y-2"
      >
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            <Cloud className="w-4 h-4 text-[#DF6B3B] shrink-0" />
            <div className="min-w-0">
              <div className="text-xs font-semibold text-[#F7F3EC] truncate">
                {account.providerLabel} <span className="font-mono text-[10px] text-[#A99688]">{account.alias}</span>
              </div>
              <div className="text-[9px] font-mono text-[#89776B] truncate">
                {account.verifiedIdentity || account.accountId || 'identity not probed'}
              </div>
            </div>
          </div>
          <div className="flex items-center gap-1.5 shrink-0">
            <span
              className={`text-[9px] font-mono uppercase px-1.5 py-0.5 border rounded-sm ${
                account.enabled
                  ? 'text-[#9BE2B2] border-[#3F5A48] bg-[#16211B]'
                  : 'text-[#F2A28F] border-[#5A3A31] bg-[#241310]'
              }`}
            >
              {account.enabled ? 'connected' : 'disabled'}
            </span>
            <button
              type="button"
              aria-label={`Refresh quota for ${account.providerLabel} ${account.alias}`}
              title="Refresh cached quota for this account (single-account probe)"
              onClick={() => void refreshAccountUsage(account)}
              disabled={refreshingKeys.has(key)}
              className="text-[#B9AA9D] hover:text-[#F7F3EC] border border-[#4A362D] bg-[#211613] hover:border-[#DF6B3B] rounded-sm p-1 cursor-pointer disabled:opacity-50"
            >
              {refreshingKeys.has(key)
                ? <Loader2 className="w-3 h-3 animate-spin" />
                : <RefreshCw className="w-3 h-3" />}
            </button>
          </div>
        </div>
        <div className="flex flex-wrap gap-1">
          {account.capabilities.map((cap) => (
            <span key={cap} className="text-[9px] font-mono border border-[#4A362D] px-1 py-0.5 text-[#CBBFB2]">
              {cap}
            </span>
          ))}
        </div>
        {reading ? (
          <QuotaMeter reading={reading} />
        ) : (
          <div className="text-[10px] font-mono text-[#806E62]">
            No cached usage snapshot yet — use the refresh button once per stale account.
          </div>
        )}
      </div>
    );
  };

  const renderUnconnectedCard = (entry: (typeof PROVIDER_CATALOG)[number]) => (
    <div
      key={entry.id}
      data-testid={`unconnected-compute-provider-${entry.id}`}
      className="border border-dashed border-[#594337] bg-[#160F0D] rounded-sm p-3 space-y-1.5"
    >
      <div className="flex items-center gap-2">
        <Server className="w-4 h-4 text-[#89776B]" />
        <div className="text-xs font-semibold text-[#CBBFB2]">{entry.label}</div>
      </div>
      <div className="flex flex-wrap gap-1">
        {entry.capabilities.map((cap) => (
          <span key={cap} className="text-[9px] font-mono border border-[#4A362D] px-1 py-0.5 text-[#89776B]">
            {cap}
          </span>
        ))}
      </div>
      <div className="text-[9px] font-mono text-[#806E62]">
        Not connected — add credentials in Settings → Accounts to surface it here automatically.
      </div>
    </div>
  );

  return (
    <section data-theme-surface="section" data-testid="compute-environments-panel" className="border border-[#3B2A23] bg-[#1B120F] rounded-sm overflow-hidden">
      <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 border-b border-[#382821]">
        <div>
          <h3 className="atax-text-h3 text-[#F7F3EC]">Available Compute Environments</h3>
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

        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-3">
          {localWorkers.map((worker, index) => renderLocalWorkerCard(worker, index))}
          {accounts.map((account) => renderCloudAccountCard(account))}
          {supportedUnconnected.map((entry) => renderUnconnectedCard(entry))}
        </div>

        {!loading && localWorkers.length === 0 && accounts.length === 0 && supportedUnconnected.length === 0 && (
          <div className="p-6 text-center text-xs text-[#89776B]">
            No compute environments registered. Enroll a local worker or connect a provider account in Settings.
          </div>
        )}
      </div>
    </section>
  );
}
