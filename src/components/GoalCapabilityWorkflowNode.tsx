import React from 'react';
import { Handle, Position, type NodeProps } from '@xyflow/react';
import { Workflow, HardDrive, StickyNote, Play, ArrowUpRight, GitFork } from 'lucide-react';
import { StatusLed } from './StatusLed';
import type { WorkflowInstanceProvenance, WorkflowScopeKind } from '../types/substrate';

export const GOAL_CAPABILITY_WORKFLOW_NODE_SIZE = { width: 336, height: 196 };

export interface GoalCapabilityWorkflowNodeData extends Record<string, unknown> {
  kind: 'capability_workflow';
  workflowId: string;
  revision?: number | null;
  label?: string | null;
  description?: string | null;
  status?: string | null;
  scope?: WorkflowScopeKind;
  goalId?: string | null;
  provenance?: WorkflowInstanceProvenance | null;
  nodeCount?: number;
  storageVolumeCount?: number;
  stickyNoteCount?: number;
  onOpenWorkflow?: (workflowId: string) => void;
  onExecuteWorkflow?: (workflowId: string) => void;
}

export const GoalCapabilityWorkflowNode = React.memo(function GoalCapabilityWorkflowNode({
  data,
  selected,
}: NodeProps) {
  const item = data as unknown as GoalCapabilityWorkflowNodeData;
  const workflowId = item.workflowId || 'w_unassigned';
  const title = item.label || workflowId;
  const status = item.status || 'draft';
  const isGoalInstance = item.scope === 'goal_instance' || Boolean(item.goalId || item.provenance);
  const provenance = item.provenance;

  return (
    <div
      data-testid="goal-capability-workflow-node"
      data-workflow-id={workflowId}
      data-workflow-scope={isGoalInstance ? 'goal_instance' : 'reusable'}
      className={`rounded-xl border bg-slate-950/95 text-slate-100 shadow-lg transition-all ${
        selected
          ? 'border-sky-400 ring-2 ring-sky-400/40'
          : 'border-slate-700/80 hover:border-sky-500/60'
      }`}
      style={{
        width: GOAL_CAPABILITY_WORKFLOW_NODE_SIZE.width,
        minHeight: GOAL_CAPABILITY_WORKFLOW_NODE_SIZE.height,
      }}
    >
      <Handle type="target" position={Position.Left} className="!h-3 !w-3 !bg-sky-400" />
      <Handle type="source" position={Position.Right} className="!h-3 !w-3 !bg-emerald-400" />

      <div className="flex items-center justify-between border-b border-slate-800 px-3 py-2">
        <div className="flex items-center gap-2 min-w-0">
          <Workflow className="h-4 w-4 shrink-0 text-sky-400" />
          <span className="truncate text-xs font-semibold tracking-wide text-sky-200 uppercase">
            Techne · Workflow Node
          </span>
        </div>
        <div className="flex items-center gap-1.5">
          <StatusLed status={status} />
          <span
            className={`rounded px-1.5 py-0.5 font-mono text-[10px] ${
              isGoalInstance
                ? 'bg-violet-950/80 text-violet-200 border border-violet-700/60'
                : 'bg-slate-800 text-slate-300'
            }`}
          >
            {isGoalInstance ? 'Goal Instance' : 'Reusable'}
          </span>
        </div>
      </div>

      <div className="space-y-2 px-3 py-2.5">
        <div className="truncate text-sm font-semibold text-white" title={title}>
          {title}
        </div>
        {item.description ? (
          <p className="line-clamp-2 text-xs text-slate-400">{item.description}</p>
        ) : null}

        {provenance && (
          <div
            data-testid="workflow-node-provenance"
            className="flex items-center gap-1.5 rounded-md bg-slate-900/90 border border-slate-800 px-2 py-1 text-[10px] font-mono text-slate-300"
          >
            <GitFork className="h-3 w-3 shrink-0 text-violet-300" />
            <span className="truncate">
              From {provenance.sourceWorkflowName} (rev {provenance.sourceWorkflowRevision})
            </span>
            {provenance.locallyModified && (
              <span className="shrink-0 rounded bg-amber-950/80 px-1 py-0.5 text-[9px] text-amber-200 border border-amber-700/60">
                Modified
              </span>
            )}
          </div>
        )}

        <div className="flex flex-wrap items-center gap-1.5 pt-0.5 text-[11px] text-slate-300">
          {typeof item.nodeCount === 'number' && (
            <span className="inline-flex items-center gap-1 rounded-md bg-slate-900 px-2 py-0.5 border border-slate-800">
              {item.nodeCount} graph nodes
            </span>
          )}
          {typeof item.storageVolumeCount === 'number' && item.storageVolumeCount > 0 && (
            <span className="inline-flex items-center gap-1 rounded-md bg-indigo-950/70 px-2 py-0.5 border border-indigo-800/60 text-indigo-200">
              <HardDrive className="h-3 w-3" />
              {item.storageVolumeCount} volume{item.storageVolumeCount === 1 ? '' : 's'}
            </span>
          )}
          {typeof item.stickyNoteCount === 'number' && item.stickyNoteCount > 0 && (
            <span className="inline-flex items-center gap-1 rounded-md bg-amber-950/60 px-2 py-0.5 border border-amber-800/50 text-amber-200">
              <StickyNote className="h-3 w-3" />
              {item.stickyNoteCount} note{item.stickyNoteCount === 1 ? '' : 's'}
            </span>
          )}
          {item.revision ? (
            <span className="rounded-md bg-slate-900 px-1.5 py-0.5 font-mono text-[10px] text-slate-400">
              rev {item.revision}
            </span>
          ) : null}
        </div>
      </div>

      <div className="flex items-center justify-end gap-1.5 border-t border-slate-800/80 px-3 py-2">
        {item.onExecuteWorkflow && (
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              item.onExecuteWorkflow?.(workflowId);
            }}
            className="inline-flex items-center gap-1 rounded-md bg-emerald-600/20 px-2 py-1 text-[11px] font-medium text-emerald-300 hover:bg-emerald-600/30 border border-emerald-500/30 cursor-pointer"
          >
            <Play className="h-3 w-3" />
            Execute
          </button>
        )}
        {item.onOpenWorkflow && (
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              item.onOpenWorkflow?.(workflowId);
            }}
            className="inline-flex items-center gap-1 rounded-md bg-sky-600/20 px-2 py-1 text-[11px] font-medium text-sky-200 hover:bg-sky-600/30 border border-sky-500/30 cursor-pointer"
          >
            Open Workflow Graph
            <ArrowUpRight className="h-3 w-3" />
          </button>
        )}
      </div>
    </div>
  );
});
