import React, { useState } from 'react';
import {
  AlertOctagon,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  CopyPlus,
  GitFork,
  Save,
  ShieldAlert,
} from 'lucide-react';
import type { WorkflowDefinition } from '../types/substrate';
import {
  getWorkflowHierarchyTrail,
  isGoalWorkflowInstance,
} from '../utils/workflowInstanceModel';
import type { WorkflowGraphValidationSummary } from '../utils/workflowValidationUx';
import { Button } from './ui/Button';

interface WorkflowValidationBarProps {
  workflow: WorkflowDefinition;
  graphNodeCount: number;
  validation: WorkflowGraphValidationSummary;
  sourcePresetExists: boolean;
  onSaveBackToPreset?: () => void;
  onPromoteToNewReusable?: () => void;
}

export function WorkflowValidationBar({
  workflow,
  graphNodeCount,
  validation,
  sourcePresetExists,
  onSaveBackToPreset,
  onPromoteToNewReusable,
}: WorkflowValidationBarProps) {
  const [expanded, setExpanded] = useState(false);
  const [confirmedSideEffects, setConfirmedSideEffects] = useState(false);

  const isGoalInstance = isGoalWorkflowInstance(workflow);
  const hierarchyTrail = getWorkflowHierarchyTrail(workflow, graphNodeCount);
  const provenance = workflow.provenance;

  const statusPill = (() => {
    if (validation.readinessState === 'blocked_validation') {
      return {
        label: `Blocked · ${validation.errors.length} error${validation.errors.length === 1 ? '' : 's'}`,
        className: 'border-rose-600/70 bg-rose-950/60 text-rose-200',
        icon: AlertOctagon,
      };
    }
    if (validation.readinessState === 'confirmation_required') {
      return {
        label: confirmedSideEffects
          ? `Confirmed (${validation.confirmationItems.length})`
          : `Confirm Required (${validation.confirmationItems.length})`,
        className: confirmedSideEffects
          ? 'border-emerald-600/70 bg-emerald-950/60 text-emerald-200'
          : 'border-amber-600/70 bg-amber-950/60 text-amber-200',
        icon: confirmedSideEffects ? CheckCircle2 : ShieldAlert,
      };
    }
    if (validation.readinessState === 'empty') {
      return {
        label: 'Empty Graph',
        className: 'border-[var(--atax-theme-node-border)] bg-[var(--atax-theme-canvas)] text-[var(--atax-theme-text-muted)]',
        icon: CheckCircle2,
      };
    }
    return {
      label: 'Ready',
      className: 'border-emerald-600/60 bg-emerald-950/50 text-emerald-200',
      icon: CheckCircle2,
    };
  })();

  const StatusIcon = statusPill.icon;

  return (
    <div
      data-testid="workflow-validation-bar"
      className="shrink-0 border-b border-[var(--atax-theme-grid)] bg-[var(--atax-theme-canvas-panel)]/90 px-4 py-1.5 text-[11px] font-mono z-20"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        {/* Canonical Hierarchy Trail: Goal -> Workflow Node -> Workflow Node Graph -> Graph Nodes */}
        <div className="flex flex-wrap items-center gap-1.5 min-w-0">
          <span
            className={`px-1.5 py-0.5 rounded-xs border text-[10px] uppercase font-semibold ${
              isGoalInstance
                ? 'border-violet-600/60 bg-violet-950/60 text-violet-200'
                : 'border-sky-600/60 bg-sky-950/60 text-sky-200'
            }`}
          >
            {isGoalInstance ? 'Goal Workflow Instance' : 'Reusable Workflow'}
          </span>

          <div className="hidden lg:flex items-center gap-1 text-[10px] text-[var(--atax-theme-text-muted)]">
            {hierarchyTrail.map((step, idx) => (
              <React.Fragment key={`${step.level}-${idx}`}>
                {idx > 0 && <ChevronRight className="w-3 h-3 opacity-50" />}
                <span title={step.detail} className="truncate max-w-[160px]">
                  {step.label}
                </span>
              </React.Fragment>
            ))}
          </div>

          {provenance && (
            <span
              data-testid="workflow-provenance-pill"
              className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-xs border border-[var(--atax-theme-node-border)] bg-[var(--atax-theme-canvas)] text-[10px] text-[var(--atax-theme-text-muted)]"
            >
              <GitFork className="w-3 h-3 text-violet-300 shrink-0" />
              <span>
                From {provenance.sourceWorkflowName} rev {provenance.sourceWorkflowRevision}
              </span>
              {provenance.locallyModified && (
                <span className="ml-1 px-1 rounded-xs bg-amber-950/70 text-amber-200 border border-amber-700/50">
                  Modified locally · preset unchanged
                </span>
              )}
            </span>
          )}
        </div>

        {/* Actions & Live Readiness / Validation Pill */}
        <div className="flex flex-wrap items-center gap-1.5">
          {isGoalInstance && sourcePresetExists && onSaveBackToPreset && (
            <Button
              type="button"
              variant="ghost"
              size="xs"
              data-testid="save-back-to-preset-btn"
              title="Explicitly update the reusable source Workflow preset with this Goal instance's graph"
              onClick={onSaveBackToPreset}
              className="border border-violet-600/50 text-violet-200 hover:bg-violet-950/50 text-[10px] px-2 py-0.5"
            >
              <Save className="w-3 h-3 mr-1" />
              Save Back to Preset
            </Button>
          )}
          {isGoalInstance && onPromoteToNewReusable && (
            <Button
              type="button"
              variant="ghost"
              size="xs"
              data-testid="promote-instance-btn"
              title="Save this Goal Workflow instance as a new reusable Techne Workflow"
              onClick={onPromoteToNewReusable}
              className="border border-[var(--atax-theme-node-border)] text-[var(--atax-theme-text)] text-[10px] px-2 py-0.5"
            >
              <CopyPlus className="w-3 h-3 mr-1" />
              Save as New Reusable
            </Button>
          )}

          {validation.permissionScopes.length > 0 && (
            <span
              data-testid="workflow-permission-scopes"
              className="hidden sm:inline-flex items-center gap-1 px-1.5 py-0.5 rounded-xs border border-[var(--atax-theme-node-border)] text-[10px] text-[var(--atax-theme-text-muted)]"
            >
              Perms: {validation.permissionScopes.join(', ')}
            </span>
          )}

          <button
            type="button"
            data-testid="workflow-readiness-toggle"
            onClick={() => setExpanded((v) => !v)}
            className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-xs border text-[10px] font-semibold uppercase cursor-pointer ${statusPill.className}`}
          >
            <StatusIcon className="w-3 h-3 shrink-0" />
            <span>{statusPill.label}</span>
            <ChevronDown className={`w-3 h-3 transition-transform ${expanded ? 'rotate-180' : ''}`} />
          </button>
        </div>
      </div>

      {/* Expandable Validation Errors, Typed Port Mismatches & Confirmation Checklist */}
      {expanded && (
        <div
          data-testid="workflow-validation-details"
          className="mt-2 pt-2 border-t border-[var(--atax-theme-grid)] space-y-2 text-[11px]"
        >
          {validation.errors.length > 0 && (
            <div className="space-y-1">
              <div className="text-[10px] uppercase font-semibold text-rose-300">
                Validation & Port Errors ({validation.errors.length})
              </div>
              {validation.errors.map((err) => (
                <div
                  key={err.id}
                  className="rounded-xs border border-rose-700/60 bg-rose-950/40 px-2 py-1 text-rose-200"
                >
                  [{err.code}] {err.message}
                </div>
              ))}
            </div>
          )}

          {validation.confirmationItems.length > 0 && (
            <div className="space-y-1.5">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[10px] uppercase font-semibold text-amber-200">
                  Confirmation & Permission Gate ({validation.confirmationItems.length})
                </span>
                <label className="inline-flex items-center gap-1.5 text-[10px] text-amber-100 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={confirmedSideEffects}
                    onChange={(e) => setConfirmedSideEffects(e.target.checked)}
                    className="accent-amber-400"
                  />
                  Acknowledge side-effecting operations
                </label>
              </div>
              {validation.confirmationItems.map((item) => (
                <div
                  key={item.nodeId}
                  className="rounded-xs border border-amber-700/50 bg-amber-950/30 px-2 py-1 text-amber-100"
                >
                  <span className="font-semibold">{item.nodeLabel}</span> ({item.moduleId}:
                  {item.operation}) — {item.reason}
                </div>
              ))}
            </div>
          )}

          {validation.errors.length === 0 && validation.confirmationItems.length === 0 && (
            <div className="text-emerald-300 text-[11px]">
              No cycle errors, typed port mismatches, or unconfirmed destructive operations detected.
            </div>
          )}
        </div>
      )}
    </div>
  );
}
