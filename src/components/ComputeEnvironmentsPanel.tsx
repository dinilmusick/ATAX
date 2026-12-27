import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { AlertTriangle, Cloud, Cpu, Loader2, MessageSquare, Monitor, RefreshCw, Send, Server, X } from 'lucide-react';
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

interface RemoteWorkerMessageItem {
  id: string;
  workerId: string;
  senderType: 'mcp_agent' | 'device_user' | 'owner' | string;
  senderLabel?: string;
  body: string;
  createdAt?: string;
}

function RemoteWorkerMessagesModal({
  worker,
  onClose,
}: {
  worker: LocalComputeWorkerRecord | null;
  onClose: () => void;
}) {
  const [messages, setMessages] = useState<RemoteWorkerMessageItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [draft, setDraft] = useState('');
  const listEndRef = useRef<HTMLDivElement | null>(null);

  const workerId = worker ? (worker.worker_id || worker.hostname || '') : '';
  const title = worker ? (worker.hostname || workerId) : '';

  const loadMessages = useCallback(async () => {
    if (!workerId) return;
    setLoading(true);
    try {
      const res = await fetch(
        `/api/substrate/remote-worker-messages?workerId=${encodeURIComponent(workerId)}&limit=100`,
        { cache: 'no-store' }
      );
      const payload = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(payload?.error || `Failed to load messages (HTTP ${res.status})`);
      } else {
        setMessages(Array.isArray(payload?.messages) ? payload.messages : []);
        setError(null);
      }
    } catch {
      setError('Unable to reach ATAX message board.');
    } finally {
      setLoading(false);
    }
  }, [workerId]);

  useEffect(() => {
    if (!workerId) return;
    void loadMessages();
  }, [workerId, loadMessages]);

  useEffect(() => {
    if (!worker) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [worker, onClose]);

  useEffect(() => {
    listEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages.length]);

  useSubstrateEvents({
    tables: ['atax_remote_messages'],
    onEvent: () => {
      if (workerId) void loadMessages();
    },
  });

  const handleSend = async (e: React.FormEvent) => {
    e.preventDefault();
    const text = draft.trim();
    if (!workerId || !text || sending) return;
    setSending(true);
    setError(null);
    try {
      const res = await fetch('/api/substrate/remote-worker-messages', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          workerId,
          body: text,
          senderLabel: 'ATAX Dashboard',
        }),
      });
      const payload = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(payload?.error || `Failed to send message (HTTP ${res.status})`);
      } else {
        setDraft('');
        if (payload?.message) {
          setMessages((prev) =>
            prev.some((m) => m.id === payload.message.id) ? prev : [...prev, payload.message]
          );
        } else {
          void loadMessages();
        }
      }
    } catch {
      setError('Failed to send message to worker.');
    } finally {
      setSending(false);
    }
  };

  if (!worker || typeof document === 'undefined') return null;

  return createPortal(
    <div
      role="dialog"
      aria-modal="true"
      aria-label={`Messages with ${title}`}
      data-testid="remote-worker-messages-modal"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4"
      onClick={onClose}
    >
      <div
        className="w-full max-w-xl max-h-[82vh] flex flex-col rounded-sm border border-[var(--atax-theme-node-border)] bg-[var(--atax-theme-canvas-panel)] shadow-2xl overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between gap-3 px-4 py-3 border-b border-[var(--atax-theme-node-border)]">
          <div className="flex items-center gap-2.5 min-w-0">
            <MessageSquare className="w-4 h-4 text-[var(--atax-theme-accent)] shrink-0" />
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <h3 className="text-sm font-semibold text-[var(--atax-theme-node-text)] truncate">
                  {title}
                </h3>
                <span
                  className={`inline-block w-2 h-2 rounded-full shrink-0 ${
                    worker.online ? 'bg-[#6CC48E]' : 'bg-[#89776B]'
                  }`}
                  title={worker.online ? 'Online' : 'Offline'}
                />
              </div>
              <p className="text-[11px] font-mono text-[var(--atax-theme-text-muted)] truncate">
                {workerId} · 30-day two-way message board
              </p>
            </div>
          </div>
          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              onClick={() => void loadMessages()}
              disabled={loading}
              title="Refresh messages"
              className="p-1.5 rounded-sm border border-[var(--atax-theme-node-border)] text-[var(--atax-theme-text-muted)] hover:text-[var(--atax-theme-node-text)] hover:border-[var(--atax-theme-accent)] transition-colors"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            </button>
            <button
              type="button"
              onClick={onClose}
              aria-label="Close messages"
              className="p-1.5 rounded-sm border border-[var(--atax-theme-node-border)] text-[var(--atax-theme-text-muted)] hover:text-[var(--atax-theme-node-text)] hover:border-[var(--atax-theme-accent)] transition-colors"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>

        <div className="flex-1 overflow-y-auto p-4 space-y-2.5 min-h-[260px] bg-[var(--atax-theme-canvas)]">
          {error && (
            <div role="alert" className="px-3 py-2 text-xs font-mono border border-[var(--atax-theme-accent)] bg-[var(--atax-theme-canvas-panel-strong)] text-[#F2A28F] rounded-sm">
              {error}
            </div>
          )}
          {!loading && messages.length === 0 && !error && (
            <div className="py-10 text-center text-xs text-[var(--atax-theme-text-muted)]">
              No messages yet in the last 30 days. Send a message below to reach {title}.
            </div>
          )}
          {messages.map((msg) => {
            const isFromDevice = msg.senderType === 'device_user';
            const label = isFromDevice
              ? (msg.senderLabel || title)
              : (msg.senderLabel || (msg.senderType === 'owner' ? 'ATAX Dashboard' : 'ATAX MCP Agent'));
            const ts = msg.createdAt ? msg.createdAt.replace('T', ' ').slice(0, 16) : '';
            return (
              <div
                key={msg.id}
                className={`rounded-sm border p-2.5 text-xs space-y-1 ${
                  isFromDevice
                    ? 'border-[var(--atax-theme-node-border)] bg-[var(--atax-theme-canvas-panel)] mr-6'
                    : 'border-[var(--atax-theme-accent)]/50 bg-[var(--atax-theme-canvas-panel-strong)] ml-6'
                }`}
              >
                <div className="flex items-center justify-between gap-2 text-[10px] font-mono text-[var(--atax-theme-text-muted)]">
                  <span className="font-semibold text-[var(--atax-theme-node-text)]">{label}</span>
                  <span>{ts}</span>
                </div>
                <div className="text-[var(--atax-theme-node-text)] whitespace-pre-wrap break-words">
                  {msg.body}
                </div>
              </div>
            );
          })}
          <div ref={listEndRef} />
        </div>

        <form
          onSubmit={(e) => void handleSend(e)}
          className="flex items-center gap-2 p-3 border-t border-[var(--atax-theme-node-border)] bg-[var(--atax-theme-canvas-panel)]"
        >
          <input
            type="text"
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            placeholder={`Send a message to ${title}...`}
            disabled={sending}
            autoFocus
            data-testid="remote-worker-message-input"
            className="flex-1 h-9 px-3 text-xs rounded-sm border border-[var(--atax-theme-node-border)] bg-[var(--atax-theme-canvas)] text-[var(--atax-theme-node-text)] placeholder:text-[var(--atax-theme-text-muted)] focus:outline-none focus:border-[var(--atax-theme-accent)]"
          />
          <button
            type="submit"
            disabled={sending || !draft.trim()}
            data-testid="remote-worker-message-send"
            className="h-9 px-3.5 text-xs font-medium rounded-sm bg-[var(--atax-theme-accent)] text-white disabled:opacity-45 flex items-center gap-1.5 transition-opacity"
          >
            {sending ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Send className="w-3.5 h-3.5" />}
            <span>Send</span>
          </button>
        </form>
      </div>
    </div>,
    document.body
  );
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
  const [selectedWorkerForMessages, setSelectedWorkerForMessages] = useState<LocalComputeWorkerRecord | null>(null);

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
        onDoubleClick={() => setSelectedWorkerForMessages(worker)}
        title={`Double-click to open messages with ${title}`}
        className={`h-[88px] rounded-sm border bg-[var(--atax-theme-canvas-panel-strong)] p-3 flex flex-col justify-between gap-2 transition-colors cursor-pointer select-none ${
          worker.online
            ? 'border-[var(--atax-theme-node-border)] hover:border-[var(--atax-theme-accent)]'
            : 'border-[var(--atax-theme-node-border)]/60 opacity-65'
        }`}
      >
        <div className="flex items-center justify-between gap-2 min-w-0">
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
          <MessageSquare className="w-3.5 h-3.5 shrink-0 text-[var(--atax-theme-text-muted)]" />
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
      <RemoteWorkerMessagesModal
        worker={selectedWorkerForMessages}
        onClose={() => setSelectedWorkerForMessages(null)}
      />
    </section>
  );
}
