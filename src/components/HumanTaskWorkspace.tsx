import React, { useCallback, useEffect, useState } from 'react';
import {
  CheckCircle2,
  Clock3,
  ExternalLink,
  Loader2,
  Lock,
  RefreshCw,
  Send,
  X,
} from 'lucide-react';
import type {
  ObjectVariableItem,
  StickyNoteItem,
  TaskGraphNodeData,
} from '../types/substrate';
import {
  claimHumanTask,
  clearStoredClaimToken,
  fetchHumanTaskWorkspace,
  loadStoredClaimToken,
  releaseHumanTaskClaim,
  storeClaimToken,
  submitHumanTaskResult,
  validateFinalResult,
  type HumanTaskWorkspaceView,
} from '../utils/humanTaskWorkspace';

interface HumanTaskWorkspaceProps {
  taskId: string;
  taskTitle: string;
  fallbackTask?: TaskGraphNodeData;
  contextNotes?: StickyNoteItem[];
  scopedVariables?: ObjectVariableItem[];
  onClose: () => void;
  onCompleted: () => void;
}

function formatWhen(value: string | null): string {
  if (!value) return '—';
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleString();
}

function leaseTone(claim: HumanTaskWorkspaceView['claim']): string {
  if (!claim.claimed) return 'text-[#6EE7B7]';
  if (claim.mine && !claim.leaseExpired) return 'text-[#7DD3FC]';
  if (claim.leaseExpired) return 'text-[#FBBF24]';
  return 'text-[#F87171]';
}

function buildFallbackHumanView(task: TaskGraphNodeData): HumanTaskWorkspaceView {
  return {
    task: {
      id: task.id,
      taskKey: task.readableKey,
      goalId: task.goalId ?? null,
      title: task.title,
      description: task.description || null,
      status: task.status,
      inputs: task.inputs || [],
      outputs: task.outputs || [],
      checkpoints: (task.checkpoints || []).map((cp) => ({
        parameterId: cp.parameterId,
        predicateKey: cp.predicateKey,
        objective: cp.objective,
        status: cp.status,
      })),
    },
    workspace: {
      instructions:
        task.humanWorkspace?.instructions ||
        task.description ||
        'Complete this human task and submit the output matching its typed output port.',
      context: null,
      resources: task.humanWorkspace?.resources || [],
      resultPrompt: task.humanWorkspace?.resultPrompt || 'Submit verified human deliverable',
      resultPlaceholder: 'Enter the verified human deliverable for this task...',
      resultRequired: true,
    },
    claim: {
      claimed: false,
      mine: false,
      subject: null,
      claimedAt: null,
      leaseExpiresAt: null,
      leaseExpired: false,
    },
    result: null,
  };
}

export const HumanTaskWorkspace = React.memo(function HumanTaskWorkspace({
  taskId,
  taskTitle,
  fallbackTask,
  contextNotes = [],
  scopedVariables = [],
  onClose,
  onCompleted,
}: HumanTaskWorkspaceProps) {
  const [view, setView] = useState<HumanTaskWorkspaceView | null>(null);
  const [isLocalDraft, setIsLocalDraft] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [claimToken, setClaimToken] = useState<string | null>(null);
  const [resultText, setResultText] = useState('');
  const [summaryText, setSummaryText] = useState('');
  const [submitted, setSubmitted] = useState(false);

  const applyView = useCallback((next: HumanTaskWorkspaceView) => {
    setView(next);
    if (next.result?.submittedAt) {
      setSubmitted(true);
      setClaimToken(null);
      clearStoredClaimToken(next.task.id);
      return;
    }
    if (next.claim.mine && !next.claim.leaseExpired) {
      const stored = loadStoredClaimToken(next.task.id);
      if (stored) setClaimToken(stored);
    } else {
      setClaimToken(null);
      clearStoredClaimToken(next.task.id);
    }
  }, []);

  const load = useCallback(async () => {
    setLoadError(null);
    setActionError(null);
    if (taskId.startsWith('custom-task-') && fallbackTask) {
      setIsLocalDraft(true);
      applyView(buildFallbackHumanView(fallbackTask));
      return;
    }
    try {
      const next = await fetchHumanTaskWorkspace(taskId);
      setIsLocalDraft(false);
      applyView(next);
    } catch (err) {
      if (fallbackTask) {
        setIsLocalDraft(true);
        applyView(buildFallbackHumanView(fallbackTask));
      } else {
        setLoadError(err instanceof Error ? err.message : 'Unable to load the human task workspace.');
      }
    }
  }, [taskId, applyView, fallbackTask]);

  useEffect(() => {
    void load();
  }, [load]);

  const handleClaim = useCallback(async () => {
    setBusy(true);
    setActionError(null);
    if (isLocalDraft && view) {
      const localToken = `local-claim-${taskId}-${Date.now()}`;
      storeClaimToken(taskId, localToken);
      setClaimToken(localToken);
      setView({
        ...view,
        claim: {
          claimed: true,
          mine: true,
          subject: 'Local Reviewer',
          claimedAt: new Date().toISOString(),
          leaseExpiresAt: new Date(Date.now() + 30 * 60 * 1000).toISOString(),
          leaseExpired: false,
        },
      });
      setBusy(false);
      return;
    }
    try {
      const claim = await claimHumanTask(taskId);
      storeClaimToken(taskId, claim.claimToken);
      setClaimToken(claim.claimToken);
      await load();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Unable to claim this human task.');
    } finally {
      setBusy(false);
    }
  }, [taskId, load, isLocalDraft, view]);

  const handleRelease = useCallback(async () => {
    if (!claimToken) return;
    setBusy(true);
    setActionError(null);
    if (isLocalDraft && view) {
      clearStoredClaimToken(taskId);
      setClaimToken(null);
      setView({
        ...view,
        claim: {
          claimed: false,
          mine: false,
          subject: null,
          claimedAt: null,
          leaseExpiresAt: null,
          leaseExpired: false,
        },
      });
      setBusy(false);
      return;
    }
    try {
      await releaseHumanTaskClaim(taskId, claimToken);
      clearStoredClaimToken(taskId);
      setClaimToken(null);
      await load();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Unable to release the claim.');
    } finally {
      setBusy(false);
    }
  }, [taskId, claimToken, load, isLocalDraft, view]);

  const handleRefreshView = useCallback(async () => {
    setBusy(true);
    try {
      await load();
    } finally {
      setBusy(false);
    }
  }, [load]);

  const handleSubmit = useCallback(async () => {
    if (!view || !claimToken) return;
    const validationError = validateFinalResult(resultText, view.workspace.resultRequired);
    if (validationError) {
      setActionError(validationError);
      return;
    }
    setBusy(true);
    setActionError(null);
    if (isLocalDraft) {
      clearStoredClaimToken(taskId);
      setClaimToken(null);
      setSubmitted(true);
      setView({
        ...view,
        task: { ...view.task, status: 'completed' },
        result: {
          submittedAt: new Date().toISOString(),
          summary: summaryText.trim() || resultText.trim(),
        },
      });
      onCompleted();
      setBusy(false);
      return;
    }
    try {
      await submitHumanTaskResult(taskId, {
        claimToken,
        result: { content: resultText.trim() },
        summary: summaryText.trim() || undefined,
      });
      clearStoredClaimToken(taskId);
      setClaimToken(null);
      setSubmitted(true);
      onCompleted();
      await load();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Unable to submit the result.');
    } finally {
      setBusy(false);
    }
  }, [view, claimToken, resultText, summaryText, taskId, onCompleted, load, isLocalDraft]);

  const resultValidationError = view
    ? validateFinalResult(resultText, view.workspace.resultRequired)
    : null;
  const canSubmit = Boolean(view && claimToken) && !busy && !resultValidationError && !submitted;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-[#0B0705]/85 p-4"
      role="dialog"
      aria-modal="true"
      aria-label={`Human task workspace: ${taskTitle}`}
      data-testid="human-task-workspace"
    >
      <div className="w-full max-w-3xl max-h-[85vh] flex flex-col bg-[var(--atax-theme-text)] border border-[var(--atax-theme-node-border)] rounded-md shadow-2xl">
        <header className="flex items-center justify-between gap-4 border-b border-[#C5CBBF] px-5 py-3 bg-[var(--atax-theme-canvas-panel)] rounded-t-md">
          <div className="min-w-0">
            <div className="font-mono text-[10px] uppercase tracking-[0.14em] text-[#F59E0B]">
              Human Task Workspace {isLocalDraft ? '· Canvas Draft' : ''}
            </div>
            <h2 className="font-display text-sm font-bold text-[var(--atax-theme-node-text)] truncate">
              {taskTitle}
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close workspace"
            className="p-1.5 rounded-xs text-[#DFE4D8] hover:bg-[var(--atax-theme-node-border)] cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </header>

        <div className="flex-1 overflow-y-auto p-5 space-y-4 text-xs">
          {loadError && (
            <div className="bg-[#FDE8E8] border border-[#B91C1C] text-[#B91C1C] px-3 py-2 rounded-xs font-mono">
              {loadError}
            </div>
          )}

          {!view && !loadError && (
            <div className="flex items-center gap-2 text-[#6B5A4E] font-mono py-6 justify-center">
              <Loader2 className="w-4 h-4 animate-spin" />
              Loading workspace…
            </div>
          )}

          {view && (
            <>
              <div className="flex items-center justify-between gap-3 font-mono text-[11px] bg-[#D2D8CA] border border-[#B6BEAE] px-3 py-2 rounded-xs">
                <span className="truncate">
                  Task <strong className="text-[var(--atax-theme-canvas)]">{view.task.taskKey}</strong> · status{' '}
                  <strong className="uppercase text-[#0369A1]">{view.task.status}</strong>
                </span>
                <span className={`font-semibold shrink-0 ${leaseTone(view.claim)}`}>
                  {submitted
                    ? 'Completed'
                    : !view.claim.claimed
                      ? 'Unclaimed'
                      : view.claim.mine
                        ? view.claim.leaseExpired
                          ? 'Your lease expired'
                          : 'Claimed by you'
                        : 'Claimed by another human'}
                </span>
              </div>

              {submitted && (
                <div className="flex items-start gap-2 bg-[#0A231A] border border-[#22C58B]/60 text-[#6EE7B7] px-3 py-2 rounded-xs font-mono">
                  <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" />
                  <div>
                    <div className="font-semibold">
                      {isLocalDraft
                        ? 'Human task output recorded in canvas workspace.'
                        : 'Task completed and recorded in the ledger.'}
                    </div>
                    {view.result?.summary && (
                      <div className="text-[#A7F3D0] mt-1 break-words">{view.result.summary}</div>
                    )}
                  </div>
                </div>
              )}

              <section>
                <h3 className="font-mono text-[11px] uppercase tracking-wider text-[#6B5A4E] mb-1.5">
                  Instructions
                </h3>
                {view.workspace.instructions ? (
                  <p className="text-sm text-[#2C221D] leading-relaxed whitespace-pre-wrap">
                    {view.workspace.instructions}
                  </p>
                ) : (
                  <p className="text-sm text-[#2C221D] leading-relaxed">
                    {view.task.description || view.task.title}
                  </p>
                )}
                {view.workspace.context && (
                  <p className="mt-2 text-xs text-[#5D5046] leading-relaxed whitespace-pre-wrap border-l-2 border-[#B6BEAE] pl-3">
                    {view.workspace.context}
                  </p>
                )}
              </section>

              {contextNotes.length > 0 && (
                <section>
                  <h3 className="font-mono text-[11px] uppercase tracking-wider text-[#6B5A4E] mb-1.5">
                    Attached Context Notes ({contextNotes.length})
                  </h3>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                    {contextNotes.map((note) => (
                      <div
                        key={note.id}
                        className="p-2.5 rounded-xs border border-[#B6BEAE] text-[var(--atax-theme-canvas)]"
                        style={{ backgroundColor: note.color || '#FEF08A' }}
                      >
                        <div className="font-mono text-[10px] font-bold uppercase mb-1 truncate">
                          {note.name || 'Context Note'}
                        </div>
                        <p className="text-[11px] whitespace-pre-wrap line-clamp-3">
                          {note.text || '—'}
                        </p>
                      </div>
                    ))}
                  </div>
                </section>
              )}

              {scopedVariables.length > 0 && (
                <section>
                  <h3 className="font-mono text-[11px] uppercase tracking-wider text-[#6B5A4E] mb-1.5">
                    Scoped Variables ({scopedVariables.length})
                  </h3>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                    {scopedVariables.map((v) => (
                      <div
                        key={v.variableKey || v.id}
                        className="bg-[#D2D8CA] border border-[#B6BEAE] px-2.5 py-1.5 rounded-xs font-mono text-[11px] flex items-center justify-between gap-2 text-[var(--atax-theme-canvas)]"
                      >
                        <span className="font-semibold truncate">
                          {v.ownerScope}.{v.name}
                        </span>
                        <span className="text-[#0369A1] truncate">
                          {v.value || `<${v.valueType}>`}
                        </span>
                      </div>
                    ))}
                  </div>
                </section>
              )}

              {view.workspace.resources.length > 0 && (
                <section>
                  <h3 className="font-mono text-[11px] uppercase tracking-wider text-[#6B5A4E] mb-1.5">
                    Resources
                  </h3>
                  <ul className="space-y-1.5">
                    {view.workspace.resources.map((r) => (
                      <li key={r.url}>
                        <a
                          href={r.url}
                          target="_blank"
                          rel="noreferrer"
                          className="inline-flex items-center gap-1.5 text-[#0369A1] hover:text-[#075985] hover:underline font-mono text-xs"
                        >
                          <ExternalLink className="w-3.5 h-3.5 shrink-0" />
                          <span className="truncate">{r.label}</span>
                        </a>
                        {r.description && (
                          <div className="text-[11px] text-[#5D5046] mt-0.5">{r.description}</div>
                        )}
                      </li>
                    ))}
                  </ul>
                </section>
              )}

              {(view.task.inputs.length > 0 || view.task.outputs.length > 0) && (
                <section className="grid grid-cols-2 gap-2 text-[11px] font-mono bg-[#D2D8CA] border border-[#B6BEAE] p-3 rounded-xs">
                  <div className="min-w-0">
                    <div className="uppercase tracking-wider text-[#6B5A4E] text-[10px] mb-1">
                      Inputs
                    </div>
                    {view.task.inputs.length === 0 ? (
                      <span className="text-[#6B5A4E]">None</span>
                    ) : (
                      <ul className="space-y-0.5 text-[var(--atax-theme-canvas)]">
                        {view.task.inputs.map((i) => (
                          <li key={i} className="truncate">
                            {i}
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>
                  <div className="min-w-0 border-l border-[#B6BEAE] pl-2">
                    <div className="uppercase tracking-wider text-[#6B5A4E] text-[10px] mb-1">
                      Expected Outputs
                    </div>
                    {view.task.outputs.length === 0 ? (
                      <span className="text-[#6B5A4E]">None</span>
                    ) : (
                      <ul className="space-y-0.5 text-[var(--atax-theme-canvas)]">
                        {view.task.outputs.map((o) => (
                          <li key={o} className="truncate">
                            {o}
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>
                </section>
              )}

              {view.task.checkpoints.length > 0 && (
                <section>
                  <h3 className="font-mono text-[11px] uppercase tracking-wider text-[#6B5A4E] mb-1.5">
                    Checkpoints ({view.task.checkpoints.length})
                  </h3>
                  <div className="space-y-1.5">
                    {view.task.checkpoints.map((cp) => (
                      <div
                        key={cp.parameterId}
                        className="bg-[#D2D8CA] border border-[#B6BEAE] p-2 rounded-xs font-mono text-[11px]"
                      >
                        <div className="flex items-center justify-between text-[10px] text-[#5D5046]">
                          <span>{cp.predicateKey || cp.parameterId}</span>
                          <span className="uppercase font-semibold">{cp.status}</span>
                        </div>
                        <div className="text-[var(--atax-theme-canvas)] mt-0.5">{cp.objective}</div>
                      </div>
                    ))}
                  </div>
                </section>
              )}

              {!submitted && (
                <section className="pt-2 border-t border-[#C5CBBF] space-y-2">
                  <h3 className="font-mono text-[11px] uppercase tracking-wider text-[#6B5A4E]">
                    Completion
                  </h3>

                  {!claimToken && (
                    <div className="flex items-center justify-between gap-3 bg-[#EEF1EA] border border-[#9DA594] px-3 py-2 rounded-xs">
                      <span className="font-mono text-[11px] text-[#5D5046]">
                        {view.claim.claimed && !view.claim.mine
                          ? 'Another human currently owns this task lease.'
                          : 'Claim this task to open an exclusive workspace lease.'}
                      </span>
                      {(!view.claim.claimed || view.claim.mine) && (
                        <button
                          type="button"
                          onClick={handleClaim}
                          disabled={busy}
                          className="inline-flex items-center gap-2 px-3 py-1.5 bg-[#0369A1] hover:bg-[#075985] disabled:opacity-50 text-[#F0F9FF] font-mono text-[11px] font-semibold rounded-xs transition-colors cursor-pointer"
                        >
                          <Lock className="w-3.5 h-3.5" />
                          {view.claim.mine ? 'Reclaim lease' : 'Claim task'}
                        </button>
                      )}
                    </div>
                  )}

                  {claimToken && (
                    <>
                      {view.claim.leaseExpiresAt && (
                        <div className="flex items-center gap-1.5 font-mono text-[10px] text-[#5D5046]">
                          <Clock3 className="w-3 h-3" />
                          Lease expires {formatWhen(view.claim.leaseExpiresAt)}
                        </div>
                      )}
                      <label className="flex flex-col gap-1">
                        <span className="text-[10px] uppercase text-[#5D5046] font-mono">
                          Final result (required)
                        </span>
                        <textarea
                          rows={6}
                          value={resultText}
                          onChange={(e) => setResultText(e.target.value)}
                          placeholder={
                            view.workspace.resultPlaceholder ||
                            'Describe what you completed, including anything a reviewer needs to verify the result.'
                          }
                          className="bg-[#EEF1EA] border border-[#9DA594] px-2 py-1.5 rounded-xs text-xs text-[var(--atax-theme-canvas)] font-mono resize-y"
                        />
                      </label>
                      <label className="flex flex-col gap-1">
                        <span className="text-[10px] uppercase text-[#5D5046] font-mono">
                          Summary (optional)
                        </span>
                        <input
                          type="text"
                          value={summaryText}
                          onChange={(e) => setSummaryText(e.target.value)}
                          className="bg-[#EEF1EA] border border-[#9DA594] px-2 py-1 rounded-xs text-xs text-[var(--atax-theme-canvas)]"
                        />
                      </label>
                      <div className="flex items-center justify-between gap-2">
                        <button
                          type="button"
                          onClick={handleRelease}
                          disabled={busy}
                          className="px-3 py-1.5 border border-[#9DA594] hover:bg-[#E2E6DC] disabled:opacity-50 text-[#5D5046] font-mono text-[11px] font-semibold rounded-xs transition-colors cursor-pointer"
                        >
                          Release claim
                        </button>
                        <button
                          type="button"
                          onClick={handleSubmit}
                          disabled={!canSubmit}
                          className="inline-flex items-center gap-2 px-4 py-1.5 bg-[#0369A1] hover:bg-[#075985] disabled:opacity-50 text-[#F0F9FF] font-mono text-[11px] font-semibold rounded-xs transition-colors cursor-pointer"
                        >
                          {busy ? (
                            <Loader2 className="w-3.5 h-3.5 animate-spin" />
                          ) : (
                            <Send className="w-3.5 h-3.5" />
                          )}
                          Submit completion
                        </button>
                      </div>
                    </>
                  )}
                </section>
              )}

              {actionError && (
                <div className="bg-[#FDE8E8] border border-[#B91C1C] text-[#B91C1C] px-3 py-2 rounded-xs font-mono text-[11px]">
                  {actionError}
                </div>
              )}
            </>
          )}
        </div>

        <footer className="flex items-center justify-between gap-3 border-t border-[#C5CBBF] px-5 py-2.5">
          <span className="font-mono text-[10px] text-[#89776B]">
            Workspace state is scoped to this task; completion is written to the canonical ledger.
          </span>
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={handleRefreshView}
              disabled={busy}
              className="inline-flex items-center gap-1.5 px-2.5 py-1.5 border border-[#9DA594] hover:bg-[#E2E6DC] disabled:opacity-50 text-[#5D5046] font-mono text-[11px] rounded-xs cursor-pointer"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${busy ? 'animate-spin' : ''}`} />
              Refresh
            </button>
            <button
              type="button"
              onClick={onClose}
              className="px-3 py-1.5 bg-[var(--atax-theme-canvas)] hover:bg-[#2C221D] text-[var(--atax-theme-text)] font-mono text-[11px] font-semibold rounded-xs cursor-pointer"
            >
              Close
            </button>
          </div>
        </footer>
      </div>
    </div>
  );
});
