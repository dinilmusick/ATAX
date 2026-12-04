import React, { useCallback, useEffect, useState } from 'react';
import type { NodeProps } from '@xyflow/react';
import {
  CheckSquare,
  Clock3,
  Code2,
  Cpu,
  ExternalLink,
  ListChecks,
  Lock,
  Play,
  Plus,
  RefreshCw,
  Send,
  Square,
  Trash2,
  Unlock,
} from 'lucide-react';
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
      className="relative w-full h-full rounded-sm border-2 flex flex-col overflow-hidden select-none"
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
              {task.readableKey} · Atomic Execution Frontier
            </div>
            <h3 className="font-display text-sm font-bold leading-tight truncate" style={{ color: palette.titleColor }}>
              Plan & Execution Steps
            </h3>
          </div>
        </div>

        <div className="nodrag flex items-center gap-2 shrink-0">
          <span
            data-testid="checklist-progress-badge"
            style={{
              borderColor: palette.dividerColor,
              backgroundColor: palette.trackBg,
              color: palette.titleColor,
            }}
            className="px-2 py-0.5 rounded-xs border font-mono text-[10px] font-bold tabular-nums"
          >
            {completedCount}/{steps.length} done
          </span>
          {item.onRefreshWorkspace && (
            <button
              type="button"
              aria-label="Refresh task workspace"
              title="Refresh task state"
              onClick={() => item.onRefreshWorkspace?.()}
              style={{
                borderColor: palette.dividerColor,
                backgroundColor: palette.trackBg,
                color: palette.titleColor,
              }}
              className="p-1 rounded-xs border hover:opacity-90 cursor-pointer"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${item.loadingWorkspace ? 'animate-spin' : ''}`} />
            </button>
          )}
        </div>
      </div>

      {/* Add Step Composer */}
      <form
        onSubmit={handleCreateStep}
        className="nodrag px-3.5 py-2 border-b flex items-center gap-2"
        style={{ borderColor: palette.dividerColor, backgroundColor: palette.trackBg }}
      >
        <input
          type="text"
          aria-label="New execution step"
          data-testid="checklist-new-step-input"
          value={newStepTitle}
          onChange={(e) => setNewStepTitle(e.target.value)}
          placeholder="Write next line-by-line execution step..."
          className="flex-1 min-w-0 px-2.5 py-1.5 rounded-xs border border-[var(--atax-theme-node-border)] bg-[var(--atax-theme-canvas)] font-sans text-xs text-[var(--atax-theme-text)] placeholder:text-[var(--atax-theme-text-muted)] focus:outline-none focus:border-[var(--atax-theme-accent)]"
        />
        <button
          type="submit"
          data-testid="checklist-add-step-btn"
          className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-xs bg-[#C83214] hover:bg-[#E04819] text-white font-mono text-[10px] font-semibold uppercase tracking-wider cursor-pointer shrink-0"
        >
          <Plus className="w-3.5 h-3.5" />
          Step
        </button>
      </form>

      {/* Scrollable Steps List */}
      <div className="nodrag nowheel flex-1 min-h-0 overflow-y-auto px-3.5 py-2 space-y-2">
        {steps.length === 0 ? (
          <div className="h-full flex flex-col items-center justify-center text-center px-4 py-6 text-[#89776B] space-y-1.5">
            <ListChecks className="w-7 h-7 opacity-45" />
            <p className="font-mono text-xs text-[#D8CFC2]">
              No atomic steps planned yet.
            </p>
            <p className="font-sans text-[11px] max-w-[340px]">
              Add line-by-line steps above and attach capabilities, JS script nodes, or external links to build the execution plan & audit history.
            </p>
          </div>
        ) : (
          steps.map((step, index) => {
            const linkedScripts = (step.scriptNodeIds || [])
              .map((sid) => item.availableScripts.find((sc) => sc.id === sid))
              .filter((sc): sc is NonNullable<typeof sc> => Boolean(sc));

            return (
              <div
                key={step.id}
                data-testid={`checklist-step-${step.id}`}
                data-completed={step.completed ? 'true' : 'false'}
                style={
                  step.completed
                    ? undefined
                    : { backgroundColor: palette.trackBg, borderColor: palette.dividerColor }
                }
                className={`p-2 rounded-xs border transition-colors ${
                  step.completed ? 'bg-[#081A14]/75 border-[#10B981]/45 text-[#ECFDF5]' : ''
                }`}
              >
                <div className="flex items-start gap-2">
                  <button
                    type="button"
                    aria-label={step.completed ? `Mark step "${step.title}" incomplete` : `Complete step "${step.title}"`}
                    data-testid={`checklist-toggle-${step.id}`}
                    onClick={() => item.onToggleStep?.(step.id)}
                    className="mt-0.5 shrink-0 cursor-pointer text-[#D8CFC2] hover:text-[#4ADE80]"
                  >
                    {step.completed ? (
                      <CheckSquare className="w-4 h-4 text-[#34D399]" />
                    ) : (
                      <Square className="w-4 h-4 text-[#89776B]" />
                    )}
                  </button>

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
                      <button
                        type="button"
                        aria-label={`Delete step ${step.title}`}
                        onClick={() => item.onDeleteStep?.(step.id)}
                        className="p-0.5 text-[#89776B] hover:text-[#F87171] cursor-pointer shrink-0"
                        title="Delete step"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>

                    {/* Linked Capabilities, ScriptNodes, and External URLs */}
                    <div className="flex flex-wrap items-center gap-1.5 pl-4">
                      {(step.capabilitySlugs || []).map((slug) => (
                        <span
                          key={slug}
                          className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-xs bg-[#20132C] border border-[#DF6B3B]/45 font-mono text-[9px] text-[#FED7AA]"
                        >
                          <Cpu className="w-2.5 h-2.5 text-[#DF6B3B]" />
                          <span>{slug}</span>
                          <button
                            type="button"
                            aria-label={`Remove capability ${slug}`}
                            onClick={() =>
                              item.onUpdateStep?.(step.id, {
                                capabilitySlugs: step.capabilitySlugs.filter((s) => s !== slug),
                              })
                            }
                            className="hover:text-white cursor-pointer ml-0.5"
                          >
                            ×
                          </button>
                        </span>
                      ))}

                      {linkedScripts.map((sc) => (
                        <span
                          key={sc.id}
                          className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-xs bg-[#06281F] border border-[#34D399]/45 font-mono text-[9px] text-[#A7F3D0]"
                        >
                          <Code2 className="w-2.5 h-2.5 text-[#34D399]" />
                          <span className="truncate max-w-[110px]">{sc.title}</span>
                          <button
                            type="button"
                            aria-label={`Run linked script ${sc.title}`}
                            onClick={() => item.onRunScript?.(sc.id)}
                            className="p-0.5 rounded-xs bg-[#059669] hover:bg-[#10B981] text-[#051B14] cursor-pointer"
                            title="Run linked ScriptNode"
                          >
                            <Play className="w-2 h-2 fill-current" />
                          </button>
                          <button
                            type="button"
                            aria-label={`Unlink script ${sc.title}`}
                            onClick={() =>
                              item.onUpdateStep?.(step.id, {
                                scriptNodeIds: step.scriptNodeIds.filter((id) => id !== sc.id),
                              })
                            }
                            className="hover:text-white cursor-pointer"
                          >
                            ×
                          </button>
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
                          <button
                            type="button"
                            aria-label={`Remove link ${lnk.label}`}
                            onClick={() =>
                              item.onUpdateStep?.(step.id, {
                                links: step.links.filter((l) => l.id !== lnk.id),
                              })
                            }
                            className="hover:text-white cursor-pointer ml-0.5"
                          >
                            ×
                          </button>
                        </span>
                      ))}

                      {/* Quick Attach Controls */}
                      {item.availableCapabilities.length > 0 && (
                        <select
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
                          className="px-1.5 py-0.5 rounded-xs border border-[var(--atax-theme-node-border)] bg-[var(--atax-theme-canvas)] font-mono text-[9px] text-[var(--atax-theme-text)] cursor-pointer focus:outline-none"
                        >
                          <option value="">+ Cap</option>
                          {item.availableCapabilities
                            .filter((c) => !step.capabilitySlugs.includes(c.slug))
                            .map((cap) => (
                              <option key={cap.slug} value={cap.slug}>
                                {cap.name}
                              </option>
                            ))}
                        </select>
                      )}

                      {item.availableScripts.length > 0 && (
                        <select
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
                          className="px-1.5 py-0.5 rounded-xs border border-[var(--atax-theme-node-border)] bg-[var(--atax-theme-canvas)] font-mono text-[9px] text-[var(--atax-theme-text)] cursor-pointer focus:outline-none"
                        >
                          <option value="">+ Script</option>
                          {item.availableScripts
                            .filter((sc) => !step.scriptNodeIds.includes(sc.id))
                            .map((sc) => (
                              <option key={sc.id} value={sc.id}>
                                {sc.title}
                              </option>
                            ))}
                        </select>
                      )}

                      {item.onCreateScriptForStep && (
                        <button
                          type="button"
                          data-testid={`checklist-create-script-${step.id}`}
                          aria-label={`Create script node for step ${step.title}`}
                          onClick={() => item.onCreateScriptForStep?.(step.id, step.title)}
                          className="px-1.5 py-0.5 rounded-xs border border-[#059669]/50 bg-[#06281F] hover:border-[#34D399] font-mono text-[9px] text-[#6EE7B7] cursor-pointer"
                          title="Create a ScriptNode in this task workspace and link it to this step"
                        >
                          + New Script
                        </button>
                      )}

                      <button
                        type="button"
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
                        className="px-1.5 py-0.5 rounded-xs border border-[var(--atax-theme-node-border)] bg-[var(--atax-theme-canvas)] hover:border-[var(--atax-theme-accent)] font-mono text-[9px] text-[var(--atax-theme-text)] cursor-pointer"
                      >
                        + Link
                      </button>
                    </div>

                    {editingLinkStepId === step.id && (
                      <div className="pl-4 pt-1 flex flex-col gap-1">
                        <div className="flex items-center gap-1.5">
                          <input
                            type="text"
                            placeholder="Label (optional)"
                            value={linkLabel}
                            onChange={(e) => setLinkLabel(e.target.value)}
                            className="w-28 px-2 py-1 rounded-xs border border-white/15 bg-[#0B0D14] font-mono text-[10px] text-[#F7F3EC] focus:outline-none"
                          />
                          <input
                            type="url"
                            placeholder="https://..."
                            value={linkUrl}
                            onChange={(e) => setLinkUrl(e.target.value)}
                            className="flex-1 min-w-0 px-2 py-1 rounded-xs border border-white/15 bg-[#0B0D14] font-mono text-[10px] text-[#F7F3EC] focus:outline-none"
                          />
                          <button
                            type="button"
                            onClick={() => handleConfirmAddLink(step.id, step.links || [])}
                            className="px-2 py-1 rounded-xs bg-[#0284C7] hover:bg-[#0EA5E9] text-white font-mono text-[10px] font-semibold cursor-pointer"
                          >
                            Add
                          </button>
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
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void handleClaim()}
                  className="inline-flex items-center gap-1 px-2 py-1 rounded-xs bg-[#C83214] hover:bg-[#E04819] text-white font-mono text-[10px] font-semibold uppercase disabled:opacity-50 cursor-pointer shrink-0"
                >
                  <Lock className="w-3 h-3" />
                  Claim
                </button>
              ) : claim.mine && !claim.leaseExpired && claimToken ? (
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void handleRelease()}
                  className="inline-flex items-center gap-1 px-2 py-1 rounded-xs border border-white/25 bg-black/35 hover:bg-black/50 text-[#F7F3EC] font-mono text-[10px] uppercase disabled:opacity-50 cursor-pointer shrink-0"
                >
                  <Unlock className="w-3 h-3" />
                  Release
                </button>
              ) : (
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void handleClaim()}
                  className="inline-flex items-center gap-1 px-2 py-1 rounded-xs bg-[#D97706] hover:bg-[#B45309] text-white font-mono text-[10px] uppercase disabled:opacity-50 cursor-pointer shrink-0"
                >
                  <Clock3 className="w-3 h-3" />
                  Reclaim
                </button>
              )}

              <input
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
                className="flex-1 min-w-0 px-2 py-1 rounded-xs border border-white/15 bg-black/40 font-mono text-[10px] text-[#F7F3EC] placeholder:text-white/40 focus:outline-none focus:border-[#F59E0B] disabled:opacity-55"
              />
              <button
                type="button"
                disabled={!canHumanSubmit || busy}
                onClick={() => void handleSubmitDeliverable()}
                className="inline-flex items-center gap-1 px-2 py-1 rounded-xs bg-[#0F766E] hover:bg-[#115E59] text-white font-mono text-[10px] font-semibold uppercase disabled:opacity-45 cursor-pointer shrink-0"
              >
                <Send className="w-3 h-3" />
                Submit
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
});
