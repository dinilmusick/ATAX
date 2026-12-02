import React, { useCallback, useEffect, useState } from 'react';
import {
  Activity,
  Box,
  CheckCircle2,
  Clock3,
  Cpu,
  ExternalLink,
  Globe,
  Loader2,
  Lock,
  RefreshCw,
  Send,
  ShieldCheck,
  StickyNote,
  Terminal,
  Workflow,
  X,
} from 'lucide-react';
import type {
  ObjectVariableItem,
  StickyNoteItem,
  TaskGraphNodeData,
  WorkflowDefinition,
} from '../types/substrate';
import { getActivityToken } from '../utils/executionProjection';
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

interface TaskWorkspaceProps {
  task: TaskGraphNodeData;
  contextNotes?: StickyNoteItem[];
  scopedVariables?: ObjectVariableItem[];
  capabilityWorkflows?: WorkflowDefinition[];
  onClose: () => void;
  onCompleted: () => void;
  onRefresh?: () => Promise<void> | void;
}

function formatWhen(value: string | null | undefined): string {
  if (!value) return '—';
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleString();
}

export const TaskWorkspace = React.memo(function TaskWorkspace({
  task: initialTask,
  contextNotes = [],
  scopedVariables = [],
  capabilityWorkflows = [],
  onClose,
  onCompleted,
  onRefresh,
}: TaskWorkspaceProps) {
  const [liveTask, setLiveTask] = useState<TaskGraphNodeData>(initialTask);
  const [humanView, setHumanView] = useState<HumanTaskWorkspaceView | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [claimToken, setClaimToken] = useState<string | null>(null);
  const [resultText, setResultText] = useState('');
  const [summaryText, setSummaryText] = useState('');
  const [submitted, setSubmitted] = useState(false);

  useEffect(() => {
    setLiveTask(initialTask);
  }, [initialTask]);

  const isHuman = liveTask.executionActorType === 'human';
  const execution = liveTask.execution;
  const activityToken = getActivityToken(execution?.activityState || 'idle');

  const applyHumanView = useCallback((next: HumanTaskWorkspaceView) => {
    setHumanView(next);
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

  const loadWorkspace = useCallback(async () => {
    setLoadError(null);
    setActionError(null);
    if (initialTask.id.startsWith('custom-task-')) {
      return;
    }
    try {
      const taskRes = await fetch(
        `/api/substrate/tasks/${encodeURIComponent(initialTask.id)}/workspace`
      );
      if (taskRes.ok) {
        const taskBody = (await taskRes.json()) as TaskGraphNodeData;
        if (taskBody && taskBody.id) {
          setLiveTask(taskBody);
        }
      }
      if (initialTask.executionActorType === 'human') {
        const next = await fetchHumanTaskWorkspace(initialTask.id);
        applyHumanView(next);
      }
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : 'Unable to load task workspace.');
    }
  }, [initialTask.id, initialTask.executionActorType, applyHumanView]);

  useEffect(() => {
    void loadWorkspace();
  }, [loadWorkspace]);

  const handleClaim = useCallback(async () => {
    setBusy(true);
    setActionError(null);
    try {
      const claim = await claimHumanTask(liveTask.id);
      storeClaimToken(liveTask.id, claim.claimToken);
      setClaimToken(claim.claimToken);
      await loadWorkspace();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Unable to claim this human task.');
    } finally {
      setBusy(false);
    }
  }, [liveTask.id, loadWorkspace]);

  const handleRelease = useCallback(async () => {
    if (!claimToken) return;
    setBusy(true);
    setActionError(null);
    try {
      await releaseHumanTaskClaim(liveTask.id, claimToken);
      clearStoredClaimToken(liveTask.id);
      setClaimToken(null);
      await loadWorkspace();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Unable to release the claim.');
    } finally {
      setBusy(false);
    }
  }, [liveTask.id, claimToken, loadWorkspace]);

  const handleRefresh = useCallback(async () => {
    setBusy(true);
    try {
      await loadWorkspace();
      await onRefresh?.();
    } finally {
      setBusy(false);
    }
  }, [loadWorkspace, onRefresh]);

  const handleSubmit = useCallback(async () => {
    if (!humanView || !claimToken) return;
    const validationError = validateFinalResult(resultText, humanView.workspace.resultRequired);
    if (validationError) {
      setActionError(validationError);
      return;
    }
    setBusy(true);
    setActionError(null);
    try {
      await submitHumanTaskResult(liveTask.id, {
        claimToken,
        result: { content: resultText.trim() },
        summary: summaryText.trim() || undefined,
      });
      clearStoredClaimToken(liveTask.id);
      setClaimToken(null);
      setSubmitted(true);
      onCompleted();
      await loadWorkspace();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Unable to submit the result.');
    } finally {
      setBusy(false);
    }
  }, [humanView, claimToken, resultText, summaryText, liveTask.id, onCompleted, loadWorkspace]);

  const resultValidationError = humanView
    ? validateFinalResult(resultText, humanView.workspace.resultRequired)
    : null;
  const canSubmit = Boolean(humanView && claimToken) && !busy && !resultValidationError && !submitted;

  const activeContextId = execution?.activeContextNodeId || null;
  const capabilities = execution?.capabilities || [];
  const executionLog = execution?.executionLog || [];
  const heartbeat = execution?.heartbeat;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-[#0B0705]/85 p-4"
      role="dialog"
      aria-modal="true"
      aria-label={`Task workspace: ${liveTask.title}`}
      data-testid="task-workspace"
      data-actor-type={liveTask.executionActorType}
    >
      <div className="w-full max-w-4xl max-h-[88vh] flex flex-col bg-[#F2EBE1] border border-[#382821] rounded-md shadow-2xl text-[#18120F]">
        <header className="flex items-center justify-between gap-4 border-b border-[#C5CBBF] px-5 py-3 bg-[#1A110E] rounded-t-md">
          <div className="min-w-0">
            <div className="flex items-center gap-2 font-mono text-[10px] uppercase tracking-[0.14em] text-[#89776B]">
              <span>{isHuman ? 'Human Task Workspace' : 'Agent Task Workspace'}</span>
              <span>·</span>
              <span>{liveTask.readableKey}</span>
            </div>
            <h2 className="font-display text-sm font-bold text-[#F7F3EC] truncate mt-0.5">
              {liveTask.title}
            </h2>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <span
              data-testid="workspace-activity-badge"
              className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-xs font-mono text-[10px] font-semibold border"
              style={{
                color: activityToken.color,
                borderColor: activityToken.borderColor,
                backgroundColor: activityToken.bgColor,
              }}
            >
              <span
                aria-hidden="true"
                className={`w-2 h-2 rounded-full ${activityToken.animate ? 'atax-activity-pulse' : ''}`}
                style={{ backgroundColor: activityToken.color }}
              />
              <span>{activityToken.label}</span>
            </span>
            <button
              type="button"
              onClick={onClose}
              aria-label="Close workspace"
              className="p-1.5 rounded-xs text-[#DFE4D8] hover:bg-[#382821] cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </header>

        <div className="flex-1 overflow-y-auto p-5 space-y-4 text-xs">
          {loadError && (
            <div className="bg-[#FDE8E8] border border-[#B91C1C] text-[#B91C1C] px-3 py-2 rounded-xs font-mono">
              {loadError}
            </div>
          )}

          {/* Execution State Summary */}
          <section className="flex flex-wrap items-center justify-between gap-3 font-mono text-[11px] bg-[#D2D8CA] border border-[#B6BEAE] px-3 py-2 rounded-xs">
            <div className="flex items-center gap-3 min-w-0">
              <span className="inline-flex items-center gap-1 font-semibold text-[#18120F]">
                <Terminal className="w-3.5 h-3.5 text-[#0369A1]" />
                <span className="uppercase">{liveTask.status}</span>
              </span>
              <span className="text-[#5D5046] truncate">
                {liveTask.occupancy.currentStep || liveTask.description || 'No active step recorded'}
              </span>
            </div>
            <div className="text-[10px] text-[#5D5046] shrink-0">
              {liveTask.occupancy.agentDisplayLabel ||
                (humanView?.claim.claimed
                  ? humanView.claim.mine
                    ? 'Claimed by you'
                    : 'Claimed by another human'
                  : 'Unclaimed')}
            </div>
          </section>

          {/* Agent Heartbeat Sticky Note (projected from canonical ledger, never synthesized) */}
          {!isHuman && (
            <section
              data-testid="agent-heartbeat-sticky-note"
              className="bg-[#FEF08A] border border-[#CA8A04]/50 rounded-xs p-3 text-[#18120F] shadow-xs"
            >
              <div className="flex items-center justify-between gap-2 border-b border-[#18120F]/15 pb-1.5 mb-2 font-mono text-[10px]">
                <span className="inline-flex items-center gap-1.5 font-bold uppercase tracking-wider">
                  <Activity className="w-3.5 h-3.5 text-[#166534]" />
                  <span>Agent Heartbeat Note</span>
                  <span className="px-1 py-px bg-[#18120F]/10 rounded-xs text-[9px]">
                    {heartbeat?.noteId || `heartbeat-note:${liveTask.id}`}
                  </span>
                </span>
                <span className="text-[#4A3E36]">
                  {heartbeat?.heartbeatAt
                    ? `${formatWhen(heartbeat.heartbeatAt)}${heartbeat.stale ? ' (stale)' : ''}`
                    : 'No heartbeat recorded'}
                </span>
              </div>
              <p className="font-sans text-xs font-medium whitespace-pre-wrap">
                {heartbeat?.text || 'No persisted agent heartbeat or report event recorded yet.'}
              </p>
            </section>
          )}

          {/* Context (Sticky Notes & Active Context Highlight) */}
          <section className="space-y-2">
            <h3 className="font-mono text-[11px] uppercase tracking-wider text-[#6B5A4E] flex items-center gap-1.5">
              <StickyNote className="w-3.5 h-3.5" />
              <span>Context ({contextNotes.length + (humanView?.workspace.context ? 1 : 0)})</span>
            </h3>
            {humanView?.workspace.instructions && (
              <p className="text-xs text-[#2C221D] bg-[#E5EAE0] border border-[#C5CBBF] p-2.5 rounded-xs whitespace-pre-wrap">
                {humanView.workspace.instructions}
              </p>
            )}
            {humanView?.workspace.context && (
              <p className="text-xs text-[#5D5046] border-l-2 border-[#B6BEAE] pl-3 whitespace-pre-wrap">
                {humanView.workspace.context}
              </p>
            )}
            {contextNotes.length > 0 ? (
              <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
                {contextNotes.map((note) => {
                  const stableId = note.sourceNoteId || note.id;
                  const isActive =
                    Boolean(activeContextId) &&
                    (activeContextId === note.id || activeContextId === stableId);
                  return (
                    <div
                      key={note.id}
                      data-active-context={isActive ? 'true' : 'false'}
                      className={`p-2.5 rounded-xs border text-xs transition-shadow ${
                        isActive ? 'atax-context-glow border-[#16A34A]' : 'border-[#B6BEAE]'
                      }`}
                      style={{ backgroundColor: note.color || '#FEF08A' }}
                    >
                      <div className="flex items-center justify-between gap-2 font-mono text-[10px] font-bold uppercase mb-1">
                        <span className="truncate">{note.name || 'Context Note'}</span>
                        {isActive && (
                          <span className="px-1 py-px rounded-xs bg-[#166534] text-[#ECFDF5] text-[9px]">
                            Active
                          </span>
                        )}
                        {note.isProxy && !isActive && (
                          <span className="px-1 py-px rounded-xs bg-[#0369A1]/15 text-[#075985] text-[9px]">
                            Proxy
                          </span>
                        )}
                      </div>
                      <p className="text-[11px] text-[#2C221D] line-clamp-3 whitespace-pre-wrap">
                        {note.text || '—'}
                      </p>
                    </div>
                  );
                })}
              </div>
            ) : (
              !humanView?.workspace.context && (
                <p className="text-[11px] font-mono text-[#6B5A4E]">
                  No context sticky notes attached to this task scope.
                </p>
              )
            )}
          </section>

          {/* Capabilities & Task-Scoped Environments (Browser is a capability) */}
          <section className="space-y-2">
            <h3 className="font-mono text-[11px] uppercase tracking-wider text-[#6B5A4E] flex items-center gap-1.5">
              <Cpu className="w-3.5 h-3.5" />
              <span>Capabilities & Environments ({capabilities.length})</span>
            </h3>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
              {capabilities.map((cap) => {
                const isBrowser = cap.environmentKind === 'browser';
                return (
                  <div
                    key={cap.capabilitySlug}
                    data-active-capability={cap.active ? 'true' : 'false'}
                    className={`p-2.5 rounded-xs border font-mono text-[11px] transition-all ${
                      cap.active
                        ? 'bg-[#DCFCE7] border-[#16A34A] ring-2 ring-[#4ADE80]/40'
                        : 'bg-[#E5EAE0] border-[#B6BEAE]'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="inline-flex items-center gap-1.5 font-semibold text-[#18120F] truncate">
                        {isBrowser ? (
                          <Globe className="w-3.5 h-3.5 text-[#0369A1] shrink-0" />
                        ) : (
                          <Cpu className="w-3.5 h-3.5 text-[#6B5A4E] shrink-0" />
                        )}
                        <span className="truncate">{cap.capabilityName}</span>
                      </span>
                      <span
                        className={`px-1.5 py-px rounded-xs text-[9px] uppercase font-bold ${
                          cap.active
                            ? 'bg-[#166534] text-[#ECFDF5]'
                            : 'bg-[#D2D8CA] text-[#5D5046]'
                        }`}
                      >
                        {cap.active ? 'Active' : cap.environmentKind}
                      </span>
                    </div>
                    <div className="text-[10px] text-[#5D5046] mt-1 truncate">
                      Scope: {cap.sessionScope}
                      {cap.sessionId ? ` · Session: ${cap.sessionId}` : ''}
                    </div>
                    <div className="text-[10px] text-[#6B5A4E] mt-0.5 truncate">
                      {cap.isolationBoundary}
                    </div>
                    {cap.lastActionMessage && (
                      <div className="text-[10px] text-[#18120F] mt-1 truncate border-t border-black/10 pt-1">
                        {cap.lastActionMessage}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </section>

          {/* Capability Workflows */}
          <section data-testid="task-capability-workflows" className="space-y-2">
            <h3 className="font-mono text-[11px] uppercase tracking-wider text-[#6B5A4E] flex items-center gap-1.5">
              <Workflow className="w-3.5 h-3.5" />
              <span>Capability Workflows ({capabilityWorkflows.length})</span>
            </h3>
            {capabilityWorkflows.length === 0 ? (
              <p className="text-[11px] font-mono text-[#6B5A4E]">
                No chained capability workflows attached to this task.
              </p>
            ) : (
              <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
                {capabilityWorkflows.map((wf) => (
                  <div
                    key={wf.id}
                    className="bg-[#E5EAE0] border border-[#B6BEAE] p-2.5 rounded-xs font-mono text-[11px]"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-semibold text-[#18120F] truncate">{wf.name}</span>
                      <span className="px-1.5 py-px rounded-xs bg-[#D2D8CA] text-[#5D5046] text-[9px] uppercase">
                        {wf.status}
                      </span>
                    </div>
                    {wf.description && (
                      <p className="text-[10px] text-[#5D5046] mt-1 line-clamp-2">
                        {wf.description}
                      </p>
                    )}
                  </div>
                ))}
              </div>
            )}
          </section>

          {/* Typed Inputs / Outputs & Scoped Variables */}
          <section className="grid grid-cols-1 md:grid-cols-2 gap-2 text-[11px] font-mono bg-[#D2D8CA] border border-[#B6BEAE] p-3 rounded-xs">
            <div className="min-w-0">
              <div className="uppercase tracking-wider text-[#6B5A4E] text-[10px] mb-1">
                Typed Inputs
              </div>
              {liveTask.inputs.length === 0 ? (
                <span className="text-[#6B5A4E]">None declared</span>
              ) : (
                <ul className="space-y-0.5 text-[#18120F]">
                  {liveTask.inputs.map((inp) => (
                    <li key={inp} className="truncate">
                      {inp}
                    </li>
                  ))}
                </ul>
              )}
            </div>
            <div className="min-w-0 md:border-l border-[#B6BEAE] md:pl-3">
              <div className="uppercase tracking-wider text-[#6B5A4E] text-[10px] mb-1">
                Typed Outputs
              </div>
              {liveTask.outputs.length === 0 ? (
                <span className="text-[#6B5A4E]">None declared</span>
              ) : (
                <ul className="space-y-0.5 text-[#18120F]">
                  {liveTask.outputs.map((out) => (
                    <li key={out} className="truncate">
                      {out}
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </section>

          {scopedVariables.length > 0 && (
            <section className="space-y-1.5">
              <h3 className="font-mono text-[11px] uppercase tracking-wider text-[#6B5A4E] flex items-center gap-1.5">
                <Box className="w-3.5 h-3.5" />
                <span>Scoped Variables ({scopedVariables.length})</span>
              </h3>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                {scopedVariables.map((v) => (
                  <div
                    key={v.id}
                    className="bg-[#E5EAE0] border border-[#B6BEAE] px-2.5 py-1.5 rounded-xs font-mono text-[11px] flex items-center justify-between gap-2"
                  >
                    <span className="truncate font-semibold">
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

          {/* Acceptance / Eval & Evidence */}
          <section className="grid grid-cols-1 md:grid-cols-2 gap-3">
            <div className="space-y-1.5">
              <h3 className="font-mono text-[11px] uppercase tracking-wider text-[#6B5A4E] flex items-center gap-1.5">
                <ShieldCheck className="w-3.5 h-3.5" />
                <span>Acceptance / Eval</span>
              </h3>
              {(humanView?.workspace.resultPrompt || liveTask.humanWorkspace?.resultPrompt) && (
                <div className="bg-[#E5EAE0] border border-[#B6BEAE] px-2.5 py-1.5 rounded-xs font-mono text-[10px] text-[#2C221D]">
                  <span className="text-[#6B5A4E] uppercase mr-1">Expected:</span>
                  <span>{humanView?.workspace.resultPrompt || liveTask.humanWorkspace?.resultPrompt}</span>
                </div>
              )}
              <pre className="bg-[#18120F] text-[#7DD3FC] p-2.5 font-mono text-[10px] rounded-xs whitespace-pre-wrap break-all">
                {liveTask.evalScript || 'No evaluation script recorded.'}
              </pre>
            </div>
            <div className="space-y-1.5">
              <h3 className="font-mono text-[11px] uppercase tracking-wider text-[#6B5A4E]">
                Evidence & Checkpoints ({liveTask.checkpoints.length})
              </h3>
              {liveTask.checkpoints.length === 0 ? (
                <div className="bg-[#E5EAE0] border border-[#B6BEAE] p-2.5 rounded-xs font-mono text-[11px] text-[#5D5046]">
                  Verification status: <strong>{liveTask.verificationStatus}</strong>
                </div>
              ) : (
                <div className="space-y-1">
                  {liveTask.checkpoints.map((cp) => (
                    <div
                      key={cp.parameterId}
                      className="bg-[#E5EAE0] border border-[#B6BEAE] px-2.5 py-1.5 rounded-xs font-mono text-[10px] flex items-center justify-between gap-2"
                    >
                      <span className="truncate">{cp.objective || cp.predicateKey}</span>
                      <span className="uppercase font-bold shrink-0">{cp.status}</span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </section>

          {/* Resources (Human Task links) */}
          {humanView && humanView.workspace.resources.length > 0 && (
            <section className="space-y-1.5">
              <h3 className="font-mono text-[11px] uppercase tracking-wider text-[#6B5A4E]">
                Resources
              </h3>
              <ul className="space-y-1">
                {humanView.workspace.resources.map((r) => (
                  <li key={r.url}>
                    <a
                      href={r.url}
                      target="_blank"
                      rel="noreferrer"
                      className="inline-flex items-center gap-1.5 text-[#0369A1] hover:underline font-mono text-xs"
                    >
                      <ExternalLink className="w-3.5 h-3.5 shrink-0" />
                      <span>{r.label}</span>
                    </a>
                  </li>
                ))}
              </ul>
            </section>
          )}

          {/* Execution Event Log (projection of public.task_events) */}
          <section data-testid="task-execution-log" className="space-y-1.5">
            <h3 className="font-mono text-[11px] uppercase tracking-wider text-[#6B5A4E]">
              Execution Event Log ({executionLog.length})
            </h3>
            {executionLog.length === 0 ? (
              <div className="bg-[#E5EAE0] border border-[#B6BEAE] px-3 py-2 rounded-xs font-mono text-[11px] text-[#5D5046]">
                No persisted execution events in task_events yet.
              </div>
            ) : (
              <div className="bg-[#18120F] text-[#E2E8F0] border border-[#382821] rounded-xs divide-y divide-[#2C221D] max-h-44 overflow-y-auto">
                {executionLog.map((ev) => (
                  <div key={ev.id} className="px-3 py-1.5 font-mono text-[10px] flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <span className="text-[#DF6B3B] font-semibold uppercase mr-2">
                        [{ev.category}]
                      </span>
                      <span className="text-[#94A3B8] mr-2">{ev.eventType}</span>
                      <span className="text-[#F7F3EC] break-words">{ev.message}</span>
                    </div>
                    <span className="text-[#89776B] shrink-0">{formatWhen(ev.occurredAt)}</span>
                  </div>
                ))}
              </div>
            )}
          </section>

          {/* Human Completion Controls */}
          {isHuman && !submitted && humanView && (
            <section className="pt-2 border-t border-[#C5CBBF] space-y-2">
              <h3 className="font-mono text-[11px] uppercase tracking-wider text-[#6B5A4E]">
                Human Completion
              </h3>

              {!claimToken && (
                <div className="flex items-center justify-between gap-3 bg-[#EEF1EA] border border-[#9DA594] px-3 py-2 rounded-xs">
                  <span className="font-mono text-[11px] text-[#5D5046]">
                    {humanView.claim.claimed && !humanView.claim.mine
                      ? 'Another human currently owns this task lease.'
                      : 'Claim this task to open an exclusive workspace lease.'}
                  </span>
                  {(!humanView.claim.claimed || humanView.claim.mine) && (
                    <button
                      type="button"
                      onClick={handleClaim}
                      disabled={busy}
                      className="inline-flex items-center gap-2 px-3 py-1.5 bg-[#0369A1] hover:bg-[#075985] disabled:opacity-50 text-[#F0F9FF] font-mono text-[11px] font-semibold rounded-xs cursor-pointer"
                    >
                      <Lock className="w-3.5 h-3.5" />
                      {humanView.claim.mine ? 'Reclaim lease' : 'Claim task'}
                    </button>
                  )}
                </div>
              )}

              {claimToken && (
                <>
                  {humanView.claim.leaseExpiresAt && (
                    <div className="flex items-center gap-1.5 font-mono text-[10px] text-[#5D5046]">
                      <Clock3 className="w-3 h-3" />
                      Lease expires {formatWhen(humanView.claim.leaseExpiresAt)}
                    </div>
                  )}
                  <label className="flex flex-col gap-1">
                    <span className="text-[10px] uppercase text-[#5D5046] font-mono">
                      Final result (required)
                    </span>
                    <textarea
                      rows={4}
                      value={resultText}
                      onChange={(e) => setResultText(e.target.value)}
                      placeholder={
                        humanView.workspace.resultPlaceholder ||
                        'Describe what you completed, including anything a reviewer needs to verify the result.'
                      }
                      className="bg-[#EEF1EA] border border-[#9DA594] px-2 py-1.5 rounded-xs text-xs text-[#18120F] font-mono resize-y"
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
                      className="bg-[#EEF1EA] border border-[#9DA594] px-2 py-1 rounded-xs text-xs text-[#18120F]"
                    />
                  </label>
                  <div className="flex items-center justify-between gap-2">
                    <button
                      type="button"
                      onClick={handleRelease}
                      disabled={busy}
                      className="px-3 py-1.5 border border-[#9DA594] hover:bg-[#E2E6DC] disabled:opacity-50 text-[#5D5046] font-mono text-[11px] font-semibold rounded-xs cursor-pointer"
                    >
                      Release claim
                    </button>
                    <button
                      type="button"
                      onClick={handleSubmit}
                      disabled={!canSubmit}
                      className="inline-flex items-center gap-2 px-4 py-1.5 bg-[#0369A1] hover:bg-[#075985] disabled:opacity-50 text-[#F0F9FF] font-mono text-[11px] font-semibold rounded-xs cursor-pointer"
                    >
                      {busy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Send className="w-3.5 h-3.5" />}
                      Submit completion
                    </button>
                  </div>
                </>
              )}
            </section>
          )}

          {submitted && (
            <div className="flex items-start gap-2 bg-[#0A231A] border border-[#22C58B]/60 text-[#6EE7B7] px-3 py-2 rounded-xs font-mono">
              <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" />
              <div>Task completed and recorded in the canonical ledger.</div>
            </div>
          )}

          {actionError && (
            <div className="bg-[#FDE8E8] border border-[#B91C1C] text-[#B91C1C] px-3 py-2 rounded-xs font-mono text-[11px]">
              {actionError}
            </div>
          )}
        </div>

        <footer className="flex items-center justify-between gap-3 border-t border-[#C5CBBF] px-5 py-2.5">
          <span className="font-mono text-[10px] text-[#89776B]">
            Projected from canonical Supabase task ledger & task_events.
          </span>
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={handleRefresh}
              disabled={busy}
              className="inline-flex items-center gap-1.5 px-2.5 py-1.5 border border-[#9DA594] hover:bg-[#E2E6DC] disabled:opacity-50 text-[#5D5046] font-mono text-[11px] rounded-xs cursor-pointer"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${busy ? 'animate-spin' : ''}`} />
              Refresh
            </button>
            <button
              type="button"
              onClick={onClose}
              className="px-3 py-1.5 bg-[#18120F] hover:bg-[#2C221D] text-[#F2EBE1] font-mono text-[11px] font-semibold rounded-xs cursor-pointer"
            >
              Close
            </button>
          </div>
        </footer>
      </div>
    </div>
  );
});
