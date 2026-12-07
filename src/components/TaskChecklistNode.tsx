import React, { useCallback, useEffect, useState } from 'react';
import { Handle, Position, type NodeProps } from '@xyflow/react';
import {
  CheckSquare,
  Clock3,
  Code2,
  Cpu,
  ExternalLink,
  FileCode2,
  ListChecks,
  Lock,
  Play,
  Plus,
  RefreshCw,
  Send,
  Square,
  Trash2,
  Unlock,
  Zap,
} from 'lucide-react';
import { HANDLE_ROLE_COLORS } from '../utils/handleColors';
import type { TaskChecklistStepLink } from '../types/substrate';
import type { TaskChecklistNodeData } from '../utils/taskGraphInternals';
import { useATAXTheme } from '../theme/ATAXTheme';
import { getContrastTextPalette } from '../utils/deadlineHighlight';
import { sanitizeStepExternalUrl } from '../utils/graphAnnotations';
import {
  claimHumanTask,
  clearStoredClaimToken,
  loadStoredClaimToken,
  releaseHumanTaskClaim,
  storeClaimToken,
  submitHumanTaskResult,
  validateFinalResult,
} from '../utils/humanTaskWorkspace';
import { Button } from './ui/Button';
import { SelectInput, TextInput } from './ui/Surface';

export const TaskChecklistNode = React.memo(function TaskChecklistNode({
  data,
  selected,
}: NodeProps) {
  const { theme } = useATAXTheme();
  const item = data as unknown as TaskChecklistNodeData;
  const task = item.task;
  const isHuman = task.executionActorType === 'human';
  const accent = isHuman ? 'var(--atax-theme-accent)' : 'var(--atax-theme-node-border-selected)';
  const fill = theme.tokens.nodeSystem;
  const palette = {
    ...getContrastTextPalette(fill),
    titleColor: theme.tokens.nodeText,
  };

  const [newStepTitle, setNewStepTitle] = useState('');
  const [editingLinkStepId, setEditingLinkStepId] = useState<string | null>(null);
  const [linkLabel, setLinkLabel] = useState('');
  const [linkUrl, setLinkUrl] = useState('');
  const [linkError, setLinkError] = useState<string | null>(null);

  // Human task lease & submission state (compact footer strip when executionActorType === 'human')
  const humanView = item.humanWorkspace;
  const isCustomLocal = task.id.startsWith('custom-task-');
  const [claimToken, setClaimToken] = useState<string | null>(() => loadStoredClaimToken(task.id));
  const [resultText, setResultText] = useState('');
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

  const handleSubmitDeliverable = useCallback(async () => {
    if (!claimToken) {
      setActionError('Claim lease first to submit deliverable.');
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
  }, [claimToken, humanView?.workspace?.resultRequired, item, resultText, task.id]);

  const steps = item.steps || [];
  const completedCount = steps.filter((s) => s.completed).length;

  const handleCreateStep = (e: React.FormEvent) => {
    e.preventDefault();
    const clean = newStepTitle.trim();
    if (!clean) return;
    item.onAddStep?.({ title: clean });
    setNewStepTitle('');
  };

  const handleConfirmAddLink = (stepId: string, existingLinks: TaskChecklistStepLink[]) => {
    const safeUrl = sanitizeStepExternalUrl(linkUrl);
    if (!safeUrl) {
      setLinkError('Enter a valid http:// or https:// URL.');
      return;
    }
    const nextLink: TaskChecklistStepLink = {
      id: `lnk-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      label: linkLabel.trim() || new URL(safeUrl).hostname,
      url: safeUrl,
    };
    item.onUpdateStep?.(stepId, {
      links: [...existingLinks, nextLink],
    });
    setEditingLinkStepId(null);
    setLinkLabel('');
    setLinkUrl('');
    setLinkError(null);
  };

  const claim = humanView?.claim;
  const canHumanSubmit = Boolean(
    !isCustomLocal &&
      !submittedAt &&
      claim?.claimed &&
      claim.mine &&
      !claim.leaseExpired &&
      claimToken
  );

  return (
    <div
      data-node-id={item.id}
      data-node-shape="task-checklist"
      data-testid={`task-checklist-node-${task.id}`}
      data-actor-type={task.executionActorType}
      style={{
        backgroundColor: fill,
        borderColor: selected ? 'var(--atax-theme-node-border-selected)' : accent,
        boxShadow: selected
          ? '0 0 0 2px var(--atax-theme-node-border-selected), 0 12px 28px rgba(0,0,0,0.35)'
          : '0 8px 24px rgba(0,0,0,0.22)',
      }}
      className="relative w-full h-full rounded-sm border-2 flex flex-col overflow-visible select-none"
    >
      {/* Header (Drag Handle) */}
      <div
        className="px-3.5 py-2.5 border-b flex items-center justify-between gap-2 cursor-grab active:cursor-grabbing"
        style={{ borderColor: palette.dividerColor, backgroundColor: palette.trackBg }}
      >
        <div className="flex items-center gap-2 min-w-0">
          <ListChecks className="w-4 h-4 shrink-0" style={{ color: accent }} />
          <div className="min-w-0">
            <div className="font-mono text-[9px] uppercase tracking-wider truncate" style={{ color: palette.mutedColor }}>
              {task.readableKey} · Code-Mode Action Frontier
            </div>
            <h3 className="font-display text-sm font-bold leading-tight truncate" style={{ color: palette.titleColor }}>
              Plan & Execution Steps
            </h3>
          </div>
        </div>

        <div className="nodrag flex items-center gap-1.5 shrink-0">
          {isHuman && item.onRunTaskWorkflow && (
            <Button
              variant="success"
              size="xs"
              data-testid="checklist-run-flow-btn"
              aria-label="Run task node workflow"
              title="Execute all numbered action workflows in order"
              disabled={Boolean(item.isWorkflowRunning)}
              onClick={() => item.onRunTaskWorkflow?.()}
              className="px-2 py-0.5 uppercase font-mono text-[10px] font-bold gap-1"
            >
              <Play className="w-2.5 h-2.5 fill-current" />
              {item.isWorkflowRunning ? 'Running…' : 'Run Flow'}
            </Button>
          )}
          {!isHuman && (
            <span
              data-testid="checklist-agent-driven-badge"
              title="Agent task workflows are executed automatically by MCP clients or periodic ATAX agents"
              style={{
                borderColor: palette.dividerColor,
                backgroundColor: palette.trackBg,
                color: palette.mutedColor,
              }}
              className="px-2 py-0.5 rounded-xs border font-mono text-[9px] uppercase tracking-wider"
            >
              {item.lastWorkflowRun
                ? `Agent · ${item.lastWorkflowRun.status}`
                : 'Agent-Driven'}
            </span>
          )}
          {item.onToggleCompiledCode && (
            <Button
              variant="secondary"
              size="iconXs"
              themeSurface={false}
              data-testid="checklist-view-code-btn"
              aria-label="View compiled Code Mode JS"
              title="Inspect compiled JavaScript workflow"
              onClick={() => item.onToggleCompiledCode?.()}
              style={{
                borderColor: palette.dividerColor,
                backgroundColor: palette.trackBg,
                color: palette.titleColor,
              }}
              className="hover:opacity-90"
            >
              <FileCode2 className="w-3.5 h-3.5" />
            </Button>
          )}
          <span
            data-testid="checklist-progress-badge"
            style={{
              borderColor: palette.dividerColor,
              backgroundColor: palette.trackBg,
              color: palette.titleColor,
            }}
            className="px-2 py-0.5 rounded-xs border font-mono text-[10px] font-bold tabular-nums"
          >
            {completedCount}/{steps.length}
          </span>
          {item.onRefreshWorkspace && (
            <Button
              variant="secondary"
              size="iconXs"
              themeSurface={false}
              aria-label="Refresh task workspace"
              title="Refresh task state"
              onClick={() => item.onRefreshWorkspace?.()}
              style={{
                borderColor: palette.dividerColor,
                backgroundColor: palette.trackBg,
                color: palette.titleColor,
              }}
              className="hover:opacity-90"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${item.loadingWorkspace ? 'animate-spin' : ''}`} />
            </Button>
          )}
        </div>
      </div>

      {/* Add Step Composer */}
      <form
        onSubmit={handleCreateStep}
        className="nodrag px-3.5 py-2 border-b flex items-center gap-2"
        style={{ borderColor: palette.dividerColor, backgroundColor: palette.trackBg }}
      >
        <TextInput
          type="text"
          aria-label="New execution step"
          data-testid="checklist-new-step-input"
          value={newStepTitle}
          onChange={(e) => setNewStepTitle(e.target.value)}
          placeholder="Write next line-by-line execution step..."
          className="flex-1 min-w-0 px-2.5 py-1.5 rounded-xs font-sans text-xs"
        />
        <Button
          type="submit"
          variant="primary"
          size="sm"
          data-testid="checklist-add-step-btn"
          className="bg-[#C83214] hover:bg-[#E04819] border-transparent text-white text-[10px] font-semibold uppercase tracking-wider shrink-0"
        >
          <Plus className="w-3.5 h-3.5" />
          Step
        </Button>
      </form>

      {/* Scrollable Steps List */}
      <div className="nodrag nowheel flex-1 min-h-0 overflow-y-auto overflow-x-visible px-3.5 py-2 space-y-2">
        {steps.length === 0 ? (
          <div className="h-full flex flex-col items-center justify-center text-center px-4 py-6 text-[#89776B] space-y-1.5">
            <ListChecks className="w-7 h-7 opacity-45" />
            <p className="font-mono text-xs text-[#D8CFC2]">
              No atomic steps planned yet.
            </p>
            <p className="font-sans text-[11px] max-w-[340px]">
              Add numbered actions above, then wire each action&apos;s ⚡ execution pin to capabilities, JS scripts, and intra-task eval gates.
            </p>
          </div>
        ) : (
          steps.map((step, index) => {
            const linkedScripts = (step.scriptNodeIds || [])
              .map((sid) => item.availableScripts.find((sc) => sc.id === sid))
              .filter((sc): sc is NonNullable<typeof sc> => Boolean(sc));
            const liveStepResult = item.lastWorkflowRun?.stepResults.find((sr) => sr.stepId === step.id);
            const runStatus = liveStepResult?.status || step.lastRunStatus || null;
            const runOutput = liveStepResult?.serializedOutput ?? step.lastOutput ?? null;
            const runError = liveStepResult?.error ?? step.lastError ?? null;

            return (
              <div
                key={step.id}
                data-testid={`checklist-step-${step.id}`}
                data-completed={step.completed ? 'true' : 'false'}
                data-run-status={runStatus || 'idle'}
                style={
                  runStatus === 'failed'
                    ? undefined
                    : step.completed
                      ? undefined
                      : { backgroundColor: palette.trackBg, borderColor: palette.dividerColor }
                }
                className={`relative p-2 pr-5 rounded-xs border transition-colors ${
                  runStatus === 'failed'
                    ? 'bg-[#2A0E0E]/85 border-[#F87171]/60 text-[#FECACA]'
                    : step.completed
                      ? 'bg-[#081A14]/75 border-[#10B981]/45 text-[#ECFDF5]'
                      : ''
                }`}
              >
                {/* Per-action Execution Pin (⚡) — starts a node workflow from this numbered action */}
                <Handle
                  id={`exec-step:${step.id}`}
                  type="source"
                  position={Position.Right}
                  title={`Action #${index + 1} Execution Pin (⚡) — drag to connect capability, script, or eval workflow`}
                  style={{
                    top: '50%',
                    right: '-18px',
                    backgroundColor:
                      runStatus === 'failed'
                        ? '#F87171'
                        : runStatus === 'passed'
                          ? '#34D399'
                          : HANDLE_ROLE_COLORS.execPin,
                    borderColor: 'var(--atax-theme-handle-border)',
                  }}
                  className="!w-3.5 !h-3.5 !border-2 !rounded-xs cursor-crosshair"
                />
                <div className="flex items-start gap-2">
                  <Button
                    variant="ghost"
                    size="none"
                    aria-label={step.completed ? `Mark step "${step.title}" incomplete` : `Complete step "${step.title}"`}
                    data-testid={`checklist-toggle-${step.id}`}
                    onClick={() => item.onToggleStep?.(step.id)}
                    className="mt-0.5 shrink-0 text-[#D8CFC2] hover:text-[#4ADE80] hover:bg-transparent"
                  >
                    {step.completed ? (
                      <CheckSquare className="w-4 h-4 text-[#34D399]" />
                    ) : (
                      <Square className="w-4 h-4 text-[#89776B]" />
                    )}
                  </Button>

                  <div className="flex-1 min-w-0 space-y-1.5">
                    <div className="flex items-center gap-1.5">
                      <span className="font-mono text-[10px] text-[#89776B] tabular-nums shrink-0">
                        #{index + 1}
                      </span>
                      <input
                        type="text"
                        aria-label={`Step ${index + 1} text`}
                        value={step.title}
                        onChange={(e) => item.onUpdateStep?.(step.id, { title: e.target.value })}
                        className={`flex-1 min-w-0 bg-transparent font-sans text-xs focus:outline-none focus:underline ${
                          step.completed ? 'line-through text-[#94A3B8]' : 'text-[#F7F3EC]'
                        }`}
                      />
                      {step.completed && step.completedAt && (
                        <span
                          data-testid={`checklist-completed-stamp-${step.id}`}
                          className="shrink-0 font-mono text-[9px] text-[#6EE7B7] tabular-nums"
                          title={`Completed ${new Date(step.completedAt).toLocaleString()} by ${step.completedBy || 'actor'}`}
                        >
                          {new Date(step.completedAt).toLocaleTimeString([], {
                            hour: '2-digit',
                            minute: '2-digit',
                          })}
                          {step.completedBy ? ` · ${step.completedBy}` : ''}
                        </span>
                      )}
                      {isHuman && item.onRunStepWorkflow && (
                        <Button
                          variant="ghost"
                          size="icon2xs"
                          data-testid={`checklist-run-step-${step.id}`}
                          aria-label={`Run step ${index + 1} workflow`}
                          title={`Run Action #${index + 1} workflow`}
                          onClick={() => item.onRunStepWorkflow?.(step.id)}
                          className="text-[#FACC15] hover:text-[#FEF08A] hover:bg-transparent shrink-0"
                        >
                          <Zap className="w-3.5 h-3.5" />
                        </Button>
                      )}
                      <Button
                        variant="ghost"
                        size="icon2xs"
                        aria-label={`Delete step ${step.title}`}
                        onClick={() => item.onDeleteStep?.(step.id)}
                        className="text-[#89776B] hover:text-[#F87171] hover:bg-transparent shrink-0"
                        title="Delete step"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </Button>
                    </div>

                    {(runError || runOutput) && (
                      <div
                        data-testid={`checklist-step-trace-${step.id}`}
                        className={`pl-4 font-mono text-[10px] truncate ${
                          runError ? 'text-[#FCA5A5]' : 'text-[#6EE7B7]'
                        }`}
                        title={runError || runOutput || ''}
                      >
                        {runError ? `✕ ${runError}` : `= ${runOutput}`}
                      </div>
                    )}

                    {/* Linked Capabilities, ScriptNodes, and External URLs */}
                    <div className="flex flex-wrap items-center gap-1.5 pl-4">
                      {(step.capabilitySlugs || []).map((slug) => (
                        <span
                          key={slug}
                          className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-xs bg-[#20132C] border border-[#DF6B3B]/45 font-mono text-[9px] text-[#FED7AA]"
                        >
                          <Cpu className="w-2.5 h-2.5 text-[#DF6B3B]" />
                          <span>{slug}</span>
                          <Button
                            variant="ghost"
                            size="none"
                            aria-label={`Remove capability ${slug}`}
                            onClick={() =>
                              item.onUpdateStep?.(step.id, {
                                capabilitySlugs: step.capabilitySlugs.filter((s) => s !== slug),
                              })
                            }
                            className="text-[inherit] hover:text-white hover:bg-transparent ml-0.5 leading-none"
                          >
                            ×
                          </Button>
                        </span>
                      ))}

                      {linkedScripts.map((sc) => (
                        <span
                          key={sc.id}
                          className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-xs bg-[#06281F] border border-[#34D399]/45 font-mono text-[9px] text-[#A7F3D0]"
                        >
                          <Code2 className="w-2.5 h-2.5 text-[#34D399]" />
                          <span className="truncate max-w-[110px]">{sc.title}</span>
                          <Button
                            variant="success"
                            size="none"
                            aria-label={`Run linked script ${sc.title}`}
                            onClick={() => item.onRunScript?.(sc.id)}
                            className="p-0.5 rounded-xs"
                            title="Run linked ScriptNode"
                          >
                            <Play className="w-2 h-2 fill-current" />
                          </Button>
                          <Button
                            variant="ghost"
                            size="none"
                            aria-label={`Unlink script ${sc.title}`}
                            onClick={() =>
                              item.onUpdateStep?.(step.id, {
                                scriptNodeIds: step.scriptNodeIds.filter((id) => id !== sc.id),
                              })
                            }
                            className="text-[inherit] hover:text-white hover:bg-transparent leading-none"
                          >
                            ×
                          </Button>
                        </span>
                      ))}

                      {(step.links || []).map((lnk) => (
                        <span
                          key={lnk.id}
                          className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-xs bg-[#0B1F33] border border-[#38BDF8]/40 font-mono text-[9px] text-[#BAE6FD]"
                        >
                          <a
                            href={lnk.url}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="inline-flex items-center gap-1 hover:underline"
                          >
                            <ExternalLink className="w-2.5 h-2.5 text-[#38BDF8]" />
                            <span className="truncate max-w-[120px]">{lnk.label}</span>
                          </a>
                          <Button
                            variant="ghost"
                            size="none"
                            aria-label={`Remove link ${lnk.label}`}
                            onClick={() =>
                              item.onUpdateStep?.(step.id, {
                                links: step.links.filter((l) => l.id !== lnk.id),
                              })
                            }
                            className="text-[inherit] hover:text-white hover:bg-transparent ml-0.5 leading-none"
                          >
                            ×
                          </Button>
                        </span>
                      ))}

                      {/* Quick Attach Controls */}
                      {item.availableCapabilities.length > 0 && (
                        <SelectInput
                          aria-label={`Add capability to ${step.title}`}
                          value=""
                          onChange={(e) => {
                            const slug = e.target.value;
                            if (!slug) return;
                            if (!step.capabilitySlugs.includes(slug)) {
                              item.onUpdateStep?.(step.id, {
                                capabilitySlugs: [...step.capabilitySlugs, slug],
                              });
                            }
                          }}
                          className="px-1.5 py-0.5 rounded-xs font-mono text-[9px] cursor-pointer"
                        >
                          <option value="">+ Cap</option>
                          {item.availableCapabilities
                            .filter((c) => !step.capabilitySlugs.includes(c.slug))
                            .map((cap) => (
                              <option key={cap.slug} value={cap.slug}>
                                {cap.name}
                              </option>
                            ))}
                        </SelectInput>
                      )}

                      {item.availableScripts.length > 0 && (
                        <SelectInput
                          aria-label={`Link script to ${step.title}`}
                          value=""
                          onChange={(e) => {
                            const sid = e.target.value;
                            if (!sid) return;
                            if (!step.scriptNodeIds.includes(sid)) {
                              item.onUpdateStep?.(step.id, {
                                scriptNodeIds: [...step.scriptNodeIds, sid],
                              });
                            }
                          }}
                          className="px-1.5 py-0.5 rounded-xs font-mono text-[9px] cursor-pointer"
                        >
                          <option value="">+ Script</option>
                          {item.availableScripts
                            .filter((sc) => !step.scriptNodeIds.includes(sc.id))
                            .map((sc) => (
                              <option key={sc.id} value={sc.id}>
                                {sc.title}
                              </option>
                            ))}
                        </SelectInput>
                      )}

                      {item.onCreateScriptForStep && (
                        <Button
                          variant="secondary"
                          size="chip"
                          themeSurface={false}
                          data-testid={`checklist-create-script-${step.id}`}
                          aria-label={`Create script node for step ${step.title}`}
                          onClick={() => item.onCreateScriptForStep?.(step.id, step.title)}
                          className="border-[#059669]/50 bg-[#06281F] hover:border-[#34D399] text-[#6EE7B7]"
                          title="Create a ScriptNode in this task workspace and link it to this step"
                        >
                          + New Script
                        </Button>
                      )}

                      <Button
                        variant="secondary"
                        size="chip"
                        themeSurface={false}
                        onClick={() => {
                          if (editingLinkStepId === step.id) {
                            setEditingLinkStepId(null);
                            setLinkError(null);
                          } else {
                            setEditingLinkStepId(step.id);
                            setLinkLabel('');
                            setLinkUrl('');
                            setLinkError(null);
                          }
                        }}
                        className="bg-[var(--atax-theme-canvas)] hover:border-[var(--atax-theme-accent)]"
                      >
                        + Link
                      </Button>
                    </div>

                    {editingLinkStepId === step.id && (
                      <div className="pl-4 pt-1 flex flex-col gap-1">
                        <div className="flex items-center gap-1.5">
                          <TextInput
                            type="text"
                            placeholder="Label (optional)"
                            value={linkLabel}
                            onChange={(e) => setLinkLabel(e.target.value)}
                            className="w-28 px-2 py-1 rounded-xs border-white/15 bg-[#0B0D14] font-mono text-[10px] text-[#F7F3EC]"
                          />
                          <TextInput
                            type="url"
                            placeholder="https://..."
                            value={linkUrl}
                            onChange={(e) => setLinkUrl(e.target.value)}
                            className="flex-1 min-w-0 px-2 py-1 rounded-xs border-white/15 bg-[#0B0D14] font-mono text-[10px] text-[#F7F3EC]"
                          />
                          <Button
                            variant="info"
                            size="xs"
                            onClick={() => handleConfirmAddLink(step.id, step.links || [])}
                            className="px-2 py-1"
                          >
                            Add
                          </Button>
                        </div>
                        {linkError && (
                          <span className="font-mono text-[9px] text-[#FCA5A5]">{linkError}</span>
                        )}
                      </div>
                    )}
                  </div>
                </div>
              </div>
            );
          })
        )}
      </div>

      {/* Compact Human Lease & Deliverable Footer Bar (shown for persisted Human Tasks) */}
      {isHuman && !isCustomLocal && (
        <div className="nodrag px-3.5 py-2 border-t border-white/15 bg-black/35 space-y-1.5">
          {(item.workspaceError || actionError) && (
            <div className="font-mono text-[10px] text-[#FCA5A5] truncate">
              {actionError || item.workspaceError}
            </div>
          )}
          {submittedAt || humanView?.result?.summary ? (
            <div className="flex items-center justify-between gap-2 font-mono text-[10px] text-[#6EE7B7]">
              <span>Deliverable submitted{submittedAt ? ` · ${new Date(submittedAt).toLocaleString()}` : ''}</span>
            </div>
          ) : (
            <div className="flex items-center gap-1.5">
              {!claim?.claimed ? (
                <Button
                  variant="primary"
                  size="xs"
                  disabled={busy}
                  onClick={() => void handleClaim()}
                  className="px-2 py-1 bg-[#C83214] hover:bg-[#E04819] border-transparent text-white font-semibold uppercase shrink-0"
                >
                  <Lock className="w-3 h-3" />
                  Claim
                </Button>
              ) : claim.mine && !claim.leaseExpired && claimToken ? (
                <Button
                  variant="secondary"
                  size="xs"
                  themeSurface={false}
                  disabled={busy}
                  onClick={() => void handleRelease()}
                  className="px-2 py-1 border-white/25 bg-black/35 hover:bg-black/50 text-[#F7F3EC] uppercase shrink-0"
                >
                  <Unlock className="w-3 h-3" />
                  Release
                </Button>
              ) : (
                <Button
                  variant="warning"
                  size="xs"
                  disabled={busy}
                  onClick={() => void handleClaim()}
                  className="px-2 py-1 uppercase shrink-0"
                >
                  <Clock3 className="w-3 h-3" />
                  Reclaim
                </Button>
              )}

              <TextInput
                type="text"
                aria-label="Human task deliverable"
                value={resultText}
                onChange={(e) => setResultText(e.target.value)}
                disabled={!canHumanSubmit || busy}
                placeholder={
                  canHumanSubmit
                    ? 'Enter final deliverable to submit...'
                    : 'Claim lease to unlock deliverable submit'
                }
                className="flex-1 min-w-0 px-2 py-1 rounded-xs border-white/15 bg-black/40 font-mono text-[10px] text-[#F7F3EC] placeholder:text-white/40 focus:border-[#F59E0B] disabled:opacity-55"
              />
              <Button
                variant="teal"
                size="xs"
                disabled={!canHumanSubmit || busy}
                onClick={() => void handleSubmitDeliverable()}
                className="px-2 py-1 uppercase shrink-0 disabled:opacity-45"
              >
                <Send className="w-3 h-3" />
                Submit
              </Button>
            </div>
          )}
        </div>
      )}
    </div>
  );
});
