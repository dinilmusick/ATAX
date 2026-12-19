import React, { useCallback, useEffect, useState } from 'react';
import { AlertTriangle, CheckCircle2, ShieldAlert, Trash2, XCircle } from 'lucide-react';

interface AgoraApprovalRecord {
  id: string;
  action_type: string;
  title: string;
  description: string;
  target_resource: string;
  account_alias: string | null;
  status: 'pending' | 'executed' | 'rejected' | 'failed';
  requested_by: string;
  reason: string;
  decision_at: string | null;
  error_message: string | null;
  execution_result: Record<string, unknown> | null;
  created_at: string;
}

export function AgoraApprovalsBanner({ refreshTick }: { refreshTick: number }) {
  const [approvals, setApprovals] = useState<AgoraApprovalRecord[]>([]);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const loadApprovals = useCallback(async () => {
    try {
      const res = await fetch('/api/agora/approvals?limit=15', { credentials: 'include' });
      if (!res.ok) return;
      const data = (await res.json()) as { ok?: boolean; approvals?: AgoraApprovalRecord[] };
      if (data.ok && Array.isArray(data.approvals)) {
        setApprovals(data.approvals);
      }
    } catch {
      // Non-fatal polling error
    }
  }, []);

  useEffect(() => {
    void loadApprovals();
    const timer = window.setInterval(() => {
      void loadApprovals();
    }, 8000);
    return () => window.clearInterval(timer);
  }, [loadApprovals, refreshTick]);

  const handleDecision = async (id: string, decision: 'confirm' | 'reject') => {
    setBusyId(id);
    setError(null);
    try {
      const res = await fetch(`/api/agora/approvals/${encodeURIComponent(id)}/${decision}`, {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      });
      const data = (await res.json().catch(() => ({}))) as { ok?: boolean; error?: string };
      if (!res.ok || data.ok === false) {
        setError(data.error || `Failed to ${decision} request (${res.status}).`);
      }
      await loadApprovals();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Approval action failed.');
    } finally {
      setBusyId(null);
    }
  };

  const pending = approvals.filter((a) => a.status === 'pending');
  const recentCompleted = approvals
    .filter((a) => a.status !== 'pending')
    .slice(0, 3);

  if (pending.length === 0 && recentCompleted.length === 0) {
    return null;
  }

  return (
    <section
      data-testid="agora-approvals-banner"
      className="shrink-0 rounded-sm border border-amber-500/40 bg-[var(--atax-theme-canvas-panel)] p-3 space-y-2.5"
    >
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2 text-xs font-mono uppercase tracking-wider text-amber-400">
          <ShieldAlert className="w-4 h-4 shrink-0" />
          <span>
            Agora Action Confirmations
            {pending.length > 0 ? ` (${pending.length} pending)` : ''}
          </span>
        </div>
        {error && (
          <span className="text-xs font-mono text-red-400 truncate max-w-md">{error}</span>
        )}
      </div>

      {pending.map((item) => {
        const isBusy = busyId === item.id;
        return (
          <div
            key={item.id}
            data-testid={`agora-approval-card-${item.id}`}
            className="rounded-xs border border-red-500/40 bg-red-950/20 p-3 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
          >
            <div className="space-y-1 min-w-0">
              <div className="flex items-center gap-2 flex-wrap">
                <AlertTriangle className="w-4 h-4 text-red-400 shrink-0" />
                <span className="font-mono text-xs font-bold text-[var(--atax-theme-node-text)]">
                  {item.title}
                </span>
                <span className="px-1.5 py-0.5 rounded-xs text-[10px] font-mono uppercase bg-red-500/20 text-red-300 border border-red-500/30">
                  {item.action_type}
                </span>
              </div>
              <div className="text-xs font-mono text-[var(--atax-theme-text-muted)] flex flex-wrap gap-x-3 gap-y-0.5">
                <span>Target: <strong className="text-[var(--atax-theme-node-text)]">{item.target_resource}</strong></span>
                {item.account_alias && <span>Account: {item.account_alias}</span>}
                <span>Requested by: {item.requested_by}</span>
              </div>
              {item.reason && (
                <p className="text-xs text-[var(--atax-theme-text)]">{item.reason}</p>
              )}
            </div>

            <div className="flex items-center gap-2 shrink-0">
              <button
                type="button"
                disabled={isBusy}
                data-testid={`agora-approval-reject-${item.id}`}
                onClick={() => void handleDecision(item.id, 'reject')}
                className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-xs border border-[var(--atax-theme-node-border)] text-xs font-mono uppercase tracking-wider text-[var(--atax-theme-text-muted)] hover:text-[var(--atax-theme-node-text)] cursor-pointer disabled:opacity-50"
              >
                <XCircle className="w-3.5 h-3.5" />
                Reject
              </button>
              <button
                type="button"
                disabled={isBusy}
                data-testid={`agora-approval-confirm-${item.id}`}
                onClick={() => void handleDecision(item.id, 'confirm')}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xs bg-red-600 hover:bg-red-500 text-white text-xs font-mono font-semibold uppercase tracking-wider cursor-pointer disabled:opacity-50"
              >
                <Trash2 className="w-3.5 h-3.5" />
                {isBusy ? 'Deleting...' : 'Confirm & Delete'}
              </button>
            </div>
          </div>
        );
      })}

      {recentCompleted.length > 0 && (
        <div className="flex flex-wrap gap-2 pt-1 border-t border-[var(--atax-theme-grid)]">
          {recentCompleted.map((item) => (
            <div
              key={item.id}
              className="inline-flex items-center gap-1.5 px-2 py-1 rounded-xs border border-[var(--atax-theme-node-border)] bg-[var(--atax-theme-canvas)] text-[11px] font-mono text-[var(--atax-theme-text-muted)]"
            >
              {item.status === 'executed' ? (
                <CheckCircle2 className="w-3 h-3 text-emerald-400" />
              ) : (
                <XCircle className="w-3 h-3 text-amber-400" />
              )}
              <span>{item.target_resource}</span>
              <span className="uppercase text-[10px] opacity-80">· {item.status}</span>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}
