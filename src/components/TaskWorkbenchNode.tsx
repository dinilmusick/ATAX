import React, { useCallback, useEffect, useState } from 'react';
import { Handle, Position, type NodeProps } from '@xyflow/react';
import {
  Bot,
  CheckCircle2,
  Clock3,
  Loader2,
  Lock,
  RefreshCw,
  Send,
  Unlock,
  UserCheck,
} from 'lucide-react';
import { StatusLed } from './StatusLed';
import { formatContextUsage } from '../utils/graphData';
import { getActivityToken } from '../utils/executionProjection';
import { DEFAULT_NODE_BODY_COLORS } from '../utils/graphAnnotations';
import { getContrastTextPalette } from '../utils/deadlineHighlight';
import {
  claimHumanTask,
  clearStoredClaimToken,
  loadStoredClaimToken,
  releaseHumanTaskClaim,
  storeClaimToken,
  submitHumanTaskResult,
  validateFinalResult,
} from '../utils/humanTaskWorkspace';
import type { TaskWorkbenchNodeData } from '../utils/taskGraphInternals';

export const TaskWorkbenchNode = React.memo(function TaskWorkbenchNode({
  data,
  selected,
}: NodeProps) {
  const item = data as unknown as TaskWorkbenchNodeData;
  const task = item.task;
  const isHuman = task.executionActorType === 'human';
  const fill =
    item.customBodyColor ||
    (isHuman ? DEFAULT_NODE_BODY_COLORS.human_task : DEFAULT_NODE_BODY_COLORS.agent_task);
  const palette = getContrastTextPalette(fill);
  const accent = isHuman ? '#F59E0B' : '#38BDF8';
  const borderColor = selected ? '#F7F3EC' : accent;

  const inputType = task.inputType || 'any';
  const outputType = task.outputType || 'any';
  const humanView = item.humanWorkspace;
  const isCustomLocal = task.id.startsWith('custom-task-');

  const [claimToken, setClaimToken] = useState<string | null>(() =>
    loadStoredClaimToken(task.id)
  );
  const [resultText, setResultText] = useState('');
  const [summaryText, setSummaryText] = useState('');
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [submittedAt, setSubmittedAt] = useState<string | null>(
    humanView?.result?.submittedAt ?? null
  );

  useEffect(() => {
    if (humanView?.result?.submittedAt) {
      setSubmittedAt(humanView.result.submittedAt);
      setClaimToken(null);
      clearStoredClaimToken(task.id);
      return;
    }
    setSubmittedAt(null);
    if (humanView?.claim?.mine && !humanView.claim.leaseExpired) {
      const stored = loadStoredClaimToken(task.id);
      if (stored) setClaimToken(stored);
    } else if (humanView && !humanView.claim.mine) {
      setClaimToken(null);
      clearStoredClaimToken(task.id);
    }
  }, [humanView, task.id]);

  const handleClaim = useCallback(async () => {
    setBusy(true);
    setActionError(null);
    try {
      const res = await claimHumanTask(task.id);
      setClaimToken(res.claimToken);
      storeClaimToken(task.id, res.claimToken);
      item.onRefreshWorkspace?.();
      item.onTaskMutated?.();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Unable to claim task lease.');
    } finally {
      setBusy(false);
    }
  }, [item, task.id]);

  const handleRelease = useCallback(async () => {
    if (!claimToken) return;
    setBusy(true);
    setActionError(null);
    try {
      await releaseHumanTaskClaim(task.id, claimToken);
      setClaimToken(null);
      clearStoredClaimToken(task.id);
      item.onRefreshWorkspace?.();
      item.onTaskMutated?.();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Unable to release lease.');
    } finally {
      setBusy(false);
    }
  }, [claimToken, item, task.id]);

  const handleSubmit = useCallback(async () => {
    if (!claimToken) {
      setActionError('Claim this task lease before submitting a deliverable.');
      return;
    }
    const validationError = validateFinalResult(
      resultText,
      humanView?.workspace?.resultRequired ?? true
    );
    if (validationError) {
      setActionError(validationError);
      return;
    }
    setBusy(true);
    setActionError(null);
    try {
      const res = await submitHumanTaskResult(task.id, {
        claimToken,
        result: { content: resultText.trim() },
        summary: summaryText.trim() || undefined,
      });
      setSubmittedAt(res.resultSubmittedAt || new Date().toISOString());
      setClaimToken(null);
      clearStoredClaimToken(task.id);
      item.onRefreshWorkspace?.();
      item.onTaskMutated?.();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Unable to submit deliverable.');
    } finally {
      setBusy(false);
    }
  }, [claimToken, humanView?.workspace?.resultRequired, item, resultText, summaryText, task.id]);

  const claim = humanView?.claim;
  const leaseLabel = !claim
    ? task.occupancy.leaseState === 'lease_valid'
      ? `Active: ${task.occupancy.agentDisplayLabel || 'Claimed'}`
      : task.occupancy.leaseState === 'lease_expired'
        ? 'Lease Expired'
        : 'Open Socket'
    : !claim.claimed
      ? 'Open Socket'
      : claim.mine && !claim.leaseExpired
        ? 'Claimed by You'
        : claim.leaseExpired
          ? 'Lease Expired'
          : `Claimed (${claim.subject || 'Other'})`;

  const canHumanSubmit = Boolean(
    !isCustomLocal &&
      !submittedAt &&
      claim?.claimed &&
      claim.mine &&
      !claim.leaseExpired &&
      claimToken
  );

  const activity = getActivityToken(task.execution?.activityState || 'idle');
  const ctx = task.contextLimit ? formatContextUsage(task.contextLimit) : null;

  return (
    <div
      data-node-id={item.id}
      data-testid={`task-workbench-node-${task.id}`}
      data-actor-type={task.executionActorType}
      style={{
        backgroundColor: fill,
        borderColor,
        boxShadow: selected
          ? `0 0 0 2px ${accent}55, 0 12px 28px rgba(0,0,0,0.55)`
          : '0 8px 22px rgba(0,0,0,0.45)',
      }}
      className="relative w-full h-full rounded-sm border-2 flex flex-col justify-between p-3.5 select-none overflow-hidden"
    >
      {/* Left Handles */}
      <Handle
        id="in-cap:capabilities"
        type="target"
        position={Position.Left}
        title="Capabilities (multi-in)"
        style={{ top: '24%', backgroundColor: '#2DD4BF', borderColor: fill }}
        className="!w-3.5 !h-3.5 !border-2 !rounded-full cursor-crosshair"
      />
      <Handle
        id="in-ctx:context"
        type="target"
        position={Position.Left}
        title="Context (multi-in)"
        style={{ top: '50%', backgroundColor: '#FBBF24', borderColor: fill }}
        className="!w-3.5 !h-3.5 !border-2 !rounded-full cursor-crosshair"
      />
      <Handle
        id={`in-typed:${inputType}`}
        type="target"
        position={Position.Left}
        title={`Typed Input (${inputType})`}
        style={{ top: '76%', backgroundColor: accent, borderColor: fill }}
        className="!w-3.5 !h-3.5 !border-2 !rounded-none cursor-crosshair"
      />

      {/* Header (Drag Handle) */}
      <div className="flex items-start justify-between gap-2 border-b border-white/15 pb-2 cursor-grab active:cursor-grabbing">
        <div className="flex items-center gap-2 min-w-0">
          {isHuman ? (
            <UserCheck className="w-5 h-5 shrink-0 text-[#F59E0B]" />
          ) : (
            <Bot className="w-5 h-5 shrink-0 text-[#38BDF8]" />
          )}
          <div className="min-w-0">
            <div
              className="font-mono text-[10px] uppercase tracking-wider opacity-80 truncate"
              style={{ color: palette.mutedColor }}
            >
              {task.readableKey} · {isHuman ? 'Human Workspace' : 'Agent Workspace'}
            </div>
            <h3
              className="font-display text-sm font-bold leading-tight truncate"
              style={{ color: palette.titleColor }}
              title={task.title}
            >
              {task.title}
            </h3>
          </div>
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          <StatusLed status={task.status} leaseState={task.occupancy.leaseState} size="sm" />
          <button
            type="button"
            aria-label="Refresh task workspace"
            title="Refresh task workspace"
            onClick={() => item.onRefreshWorkspace?.()}
            className="nodrag p-1 rounded-xs border border-white/15 bg-black/25 hover:border-white/40 cursor-pointer"
            style={{ color: palette.titleColor }}
          >
            <RefreshCw className={`w-3.5 h-3.5 ${item.loadingWorkspace ? 'animate-spin' : ''}`} />
          </button>
        </div>
      </div>

      {/* Body */}
      <div className="nodrag nowheel flex-1 min-h-0 flex flex-col gap-2 py-2 overflow-y-auto text-xs">
        <div className="flex items-center justify-between gap-2 px-2 py-1 rounded-xs bg-black/25 border border-white/10 font-mono text-[10px]">
          <span className="truncate" style={{ color: palette.titleColor }}>
            {leaseLabel}
          </span>
          <span className="shrink-0 opacity-80" style={{ color: palette.mutedColor }}>
            {task.status} · {task.verificationStatus}
          </span>
        </div>

        {ctx && (
          <div className="space-y-1 px-0.5">
            <div
              className="flex items-center justify-between font-mono text-[10px] tabular-nums"
              style={{ color: palette.mutedColor }}
            >
              <span>Context Budget</span>
              <span>
                {ctx.usedLabel} / {ctx.maxLabel} ({ctx.percent}%)
              </span>
            </div>
            <div className="w-full h-1.5 bg-black/35 rounded-full overflow-hidden">
              <div
                className={ctx.percent >= 75 ? 'h-full bg-[#EF4444]' : 'h-full bg-[#38BDF8]'}
                style={{ width: `${ctx.percent}%` }}
              />
            </div>
          </div>
        )}

        {(item.workspaceError || actionError) && (
          <div
            role="alert"
            className="px-2 py-1.5 rounded-xs border border-[#F87171]/60 bg-[#7F1D1D]/70 text-[#FEE2E2] font-mono text-[10px]"
          >
            {actionError || item.workspaceError}
          </div>
        )}

        {isHuman ? (
          submittedAt || humanView?.result?.summary ? (
            <div className="p-2.5 rounded-xs border border-[#34D399]/50 bg-[#064E3B]/55 text-[#ECFDF5] space-y-1">
              <div className="flex items-center gap-1.5 font-mono text-[10px] font-semibold uppercase">
                <CheckCircle2 className="w-3.5 h-3.5 text-[#34D399]" />
                Deliverable Submitted
              </div>
              {humanView?.result?.summary && (
                <p className="text-[11px] leading-snug line-clamp-3 opacity-90">
                  {humanView.result.summary}
                </p>
              )}
            </div>
          ) : isCustomLocal ? (
            <div className="p-2.5 rounded-xs border border-white/15 bg-black/20 text-[11px]" style={{ color: palette.mutedColor }}>
              Draft Human Task on canvas. Wire sticky notes, variables, capabilities, and eval gates freely around this workbench.
            </div>
          ) : (
            <>
              <div className="flex items-center gap-1.5">
                {!claim?.claimed ? (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void handleClaim()}
                    className="flex-1 inline-flex items-center justify-center gap-1.5 px-2.5 py-1.5 rounded-xs bg-[#C83214] hover:bg-[#E04819] text-white font-mono text-[10px] font-semibold uppercase disabled:opacity-50 cursor-pointer"
                  >
                    {busy ? <Loader2 className="w-3 h-3 animate-spin" /> : <Lock className="w-3 h-3" />}
                    Claim Lease
                  </button>
                ) : claim.mine && !claim.leaseExpired && claimToken ? (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void handleRelease()}
                    className="inline-flex items-center justify-center gap-1.5 px-2.5 py-1.5 rounded-xs border border-white/25 bg-black/30 hover:bg-black/45 text-[#F7F3EC] font-mono text-[10px] uppercase disabled:opacity-50 cursor-pointer"
                  >
                    <Unlock className="w-3 h-3" />
                    Release
                  </button>
                ) : claim.leaseExpired || (claim.mine && !claimToken) ? (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void handleClaim()}
                    className="flex-1 inline-flex items-center justify-center gap-1.5 px-2.5 py-1.5 rounded-xs bg-[#D97706] hover:bg-[#B45309] text-white font-mono text-[10px] font-semibold uppercase disabled:opacity-50 cursor-pointer"
                  >
                    <Clock3 className="w-3 h-3" />
                    Reclaim Lease
                  </button>
                ) : null}
              </div>

              <textarea
                aria-label="Human task deliverable"
                value={resultText}
                onChange={(e) => setResultText(e.target.value)}
                disabled={!canHumanSubmit || busy}
                placeholder={
                  canHumanSubmit
                    ? humanView?.workspace?.resultPlaceholder ||
                      'Enter deliverable or verification output...'
                    : 'Claim the lease above to unlock deliverable submission (or sign in via Settings)...'
                }
                className="flex-1 min-h-[78px] w-full resize-none rounded-xs border border-white/20 bg-black/35 px-2.5 py-2 font-mono text-[11px] text-[#F7F3EC] placeholder:text-white/40 focus:outline-none focus:border-[#F59E0B] disabled:opacity-60"
              />

              <div className="flex items-center gap-1.5">
                <input
                  type="text"
                  aria-label="Deliverable summary"
                  value={summaryText}
                  onChange={(e) => setSummaryText(e.target.value)}
                  disabled={!canHumanSubmit || busy}
                  placeholder="Optional concise summary"
                  className="flex-1 min-w-0 px-2 py-1 rounded-xs border border-white/15 bg-black/30 font-mono text-[10px] text-[#F7F3EC] placeholder:text-white/35 focus:outline-none focus:border-[#F59E0B] disabled:opacity-60"
                />
                <button
                  type="button"
                  disabled={!canHumanSubmit || busy}
                  onClick={() => void handleSubmit()}
                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-xs bg-[#0F766E] hover:bg-[#115E59] text-white font-mono text-[10px] font-semibold uppercase disabled:opacity-45 cursor-pointer shrink-0"
                >
                  <Send className="w-3 h-3" />
                  Submit
                </button>
              </div>
            </>
          )
        ) : (
          <div className="flex-1 min-h-0 flex flex-col justify-between gap-2">
            <div className="space-y-1.5 min-h-0">
              <div className="px-2.5 py-1.5 rounded-xs border border-white/10 bg-black/25 space-y-1">
                <div className="flex items-center justify-between font-mono text-[10px]" style={{ color: palette.mutedColor }}>
                  <span>Runtime State</span>
                  <span className="text-[#F7F3EC]">{activity.label}</span>
                </div>
                {task.occupancy.currentStep && (
                  <div
                    className="font-mono text-[10px] text-[#BAE6FD] line-clamp-2"
                    title={task.occupancy.currentStep}
                  >
                    Step: {task.occupancy.currentStep}
                  </div>
                )}
                {task.execution?.activeEnvironmentKind && (
                  <div className="font-mono text-[10px] text-[#6EE7B7] truncate">
                    Env: {task.execution.activeEnvironmentKind}
                    {task.execution.activeCapabilitySlug ? ` · ${task.execution.activeCapabilitySlug}` : ''}
                  </div>
                )}
              </div>
              {task.occupancy.blocker && (
                <div
                  className="px-2.5 py-1.5 rounded-xs border border-[#F87171]/50 bg-[#7F1D1D]/60 text-[#FEE2E2] font-mono text-[10px] line-clamp-2"
                  title={task.occupancy.blocker}
                >
                  Blocker: {task.occupancy.blocker}
                </div>
              )}
            </div>
            {(() => {
              const exec = task.execution;
              const capUses = Object.values(exec?.capabilityUsageCounts || {}).reduce(
                (acc, n) => acc + n,
                0
              );
              const ctxUses = Object.values(exec?.contextUsageCounts || {}).reduce(
                (acc, n) => acc + n,
                0
              );
              const beats = exec?.heartbeatCount ?? (exec?.heartbeat?.heartbeatAt ? 1 : 0);
              return (
                <div className="shrink-0 grid grid-cols-3 gap-1.5 font-mono text-[9px] tabular-nums">
                  <div className="px-2 py-1 rounded-xs border border-white/10 bg-black/25 flex items-center justify-between">
                    <span className="opacity-70" style={{ color: palette.mutedColor }}>
                      Caps
                    </span>
                    <span className="text-[#5EEAD4] font-bold">{capUses}×</span>
                  </div>
                  <div className="px-2 py-1 rounded-xs border border-white/10 bg-black/25 flex items-center justify-between">
                    <span className="opacity-70" style={{ color: palette.mutedColor }}>
                      Ctx
                    </span>
                    <span className="text-[#86EFAC] font-bold">{ctxUses}×</span>
                  </div>
                  <div className="px-2 py-1 rounded-xs border border-white/10 bg-black/25 flex items-center justify-between">
                    <span className="opacity-70" style={{ color: palette.mutedColor }}>
                      Beats
                    </span>
                    <span className="text-[#FDE68A] font-bold">{beats}×</span>
                  </div>
                </div>
              );
            })()}
          </div>
        )}
      </div>

      {/* Typed Output Handle */}
      <Handle
        id={`out-typed:${outputType}`}
        type="source"
        position={Position.Right}
        title={`Typed Output (${outputType})`}
        style={{ top: '50%', backgroundColor: accent, borderColor: fill }}
        className="!w-3.5 !h-3.5 !border-2 !rounded-full cursor-crosshair"
      />
    </div>
  );
});
