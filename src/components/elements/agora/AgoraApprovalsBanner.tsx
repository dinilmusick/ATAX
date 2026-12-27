import React, { useCallback, useEffect, useState } from 'react';
import { AlertTriangle, ShieldAlert, Trash2, XCircle } from 'lucide-react';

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
      const res = await fetch('/api/agora/approvals?status=pending&limit=15', { credentials: 'include' });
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

  if (pending.length === 0 && !error) {
    return null;
  }

  return (
    <section
      data-testid="agora-approvals-banner"
      className="shrink-0 rounded-md border border-white/[0.12] bg-white/[0.04] backdrop-blur-[3px] p-3 space-y-2.5"
    >
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2 text-xs font-sans uppercase tracking-wider text-white/80">
          <ShieldAlert className="w-4 h-4 shrink-0 text-amber-300/80" />
          <span>
            Agora Action Confirmations
            {pending.length > 0 ? ` (${pending.length} pending)` : ''}
          </span>
        </div>
        {error && (
          <span className="text-xs font-sans text-rose-300 truncate max-w-md">{error}</span>
        )}
      </div>

      {pending.map((item) => {
        const isBusy = busyId === item.id;
        return (
          <div
            key={item.id}
            data-testid={`agora-approval-card-${item.id}`}
            className="rounded-md border border-rose-400/25 bg-rose-500/[0.08] p-3 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
          >
            <div className="space-y-1 min-w-0">
              <div className="flex items-center gap-2 flex-wrap">
                <AlertTriangle className="w-4 h-4 text-rose-300 shrink-0" />
                <span className="font-sans text-xs font-semibold text-white/95">
                  {item.title}
                </span>
                <span className="px-1.5 py-0.5 rounded-sm text-[10px] font-sans uppercase bg-rose-500/15 text-rose-200 border border-rose-400/25">
                  {item.action_type}
                </span>
              </div>
              <div className="text-xs font-sans text-white/60 flex flex-wrap gap-x-3 gap-y-0.5">
                <span>Target: <strong className="text-white/90">{item.target_resource}</strong></span>
                {item.account_alias && <span>Account: {item.account_alias}</span>}
                <span>Requested by: {item.requested_by}</span>
              </div>
              {item.reason && (
                <p className="text-xs text-white/80">{item.reason}</p>
              )}
            </div>

            <div className="flex items-center gap-2 shrink-0">
              <button
                type="button"
                disabled={isBusy}
                data-testid={`agora-approval-reject-${item.id}`}
                onClick={() => void handleDecision(item.id, 'reject')}
                className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-sm border border-white/[0.14] bg-transparent text-xs font-sans uppercase tracking-wider text-white/70 hover:text-white hover:bg-white/[0.06] cursor-pointer disabled:opacity-50"
              >
                <XCircle className="w-3.5 h-3.5" />
                Reject
              </button>
              <button
                type="button"
                disabled={isBusy}
                data-testid={`agora-approval-confirm-${item.id}`}
                onClick={() => void handleDecision(item.id, 'confirm')}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-sm bg-rose-500/80 hover:bg-rose-500 text-white text-xs font-sans font-semibold uppercase tracking-wider cursor-pointer disabled:opacity-50"
              >
                <Trash2 className="w-3.5 h-3.5" />
                {isBusy ? 'Deleting...' : 'Confirm & Delete'}
              </button>
            </div>
          </div>
        );
      })}

    </section>
  );
}
