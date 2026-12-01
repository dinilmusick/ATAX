import React from 'react';
import { Handle, Position, type NodeProps } from '@xyflow/react';
import {
  BookOpen,
  Cpu,
  FolderGit2,
  Globe,
  Server,
  Terminal,
  Workflow,
} from 'lucide-react';
import type {
  CapabilityRecord,
  WorkflowAspectKind,
  WorkflowAspectNodeItem,
  WorkflowCapabilityNodeItem,
  WorkflowDefinition,
  WorkflowSubWorkflowNodeItem,
} from '../types/substrate';
import { DEFAULT_NODE_BODY_COLORS } from '../utils/graphAnnotations';
import { getContrastTextPalette } from '../utils/deadlineHighlight';
import type { SubWorkflowPortSpec } from '../utils/workflowComposition';

export const CAPABILITY_WORKFLOW_NODE_SIZE = { width: 320, height: 196 };
export const CAPABILITY_ASPECT_NODE_SIZE = { width: 292, height: 176 };
export const SUB_WORKFLOW_NODE_SIZE = { width: 304, height: 176 };

export interface EnrichedCapabilityWorkflowNodeData extends WorkflowCapabilityNodeItem {
  capability?: CapabilityRecord;
  customBodyColor?: string;
  [key: string]: unknown;
}

export interface EnrichedCapabilityAspectNodeData extends WorkflowAspectNodeItem {
  customBodyColor?: string;
  [key: string]: unknown;
}

export interface EnrichedSubWorkflowNodeData extends WorkflowSubWorkflowNodeItem {
  targetWorkflow?: WorkflowDefinition;
  inputPorts: SubWorkflowPortSpec[];
  outputPorts: SubWorkflowPortSpec[];
  capabilityCount: number;
  aspectCount: number;
  nestedWorkflowCount: number;
  stepLabels: string[];
  customBodyColor?: string;
  [key: string]: unknown;
}

const ASPECT_META: Record<
  WorkflowAspectKind,
  { label: string; color: string }
> = {
  mcp: { label: 'MCP', color: '#10B981' },
  api: { label: 'API', color: '#E04819' },
  scripts: { label: 'Scripts', color: '#38BDF8' },
  repo: { label: 'Repo', color: '#F59E0B' },
  skills: { label: 'Skills', color: '#C084FC' },
};

function getPortTopPercent(index: number, total: number): number {
  return Math.round(((index + 1) / (total + 1)) * 100);
}

/**
 * Capability Node inside Workflows:
 * - Left Input Handles (only rendered if present): MCP, API, Scripts, Repo
 * - Right Output Handles (only rendered if present): Skills, API, MCP, Scripts
 * Dragging a wire out from any aspect handle onto the canvas opens the item selection dialogue.
 */
export const CapabilityWorkflowNode = React.memo(function CapabilityWorkflowNode({
  data,
  selected,
}: NodeProps) {
  const node = data as unknown as EnrichedCapabilityWorkflowNodeData;
  const cap = node.capability;
  const fill = node.customBodyColor || DEFAULT_NODE_BODY_COLORS.capability;
  const palette = getContrastTextPalette(fill);
  const stroke = selected ? '#DF6B3B' : '#7C5A4C';

  const hasMcp = Boolean(cap && cap.mcpServers.length > 0);
  const hasApi = Boolean(cap && cap.endpoints.length > 0);
  const hasScripts = Boolean(cap && cap.scripts.length > 0);
  const hasRepo = Boolean(cap && cap.repos.length > 0);
  const hasSkills = Boolean(cap && cap.skills.length > 0);

  const leftPorts: Array<{ id: string; kind: WorkflowAspectKind; count: number }> = [];
  if (hasMcp) leftPorts.push({ id: 'in:mcp', kind: 'mcp', count: cap!.mcpServers.length });
  if (hasApi) leftPorts.push({ id: 'in:api', kind: 'api', count: cap!.endpoints.length });
  if (hasScripts) leftPorts.push({ id: 'in:scripts', kind: 'scripts', count: cap!.scripts.length });
  if (hasRepo) leftPorts.push({ id: 'in:repo', kind: 'repo', count: cap!.repos.length });

  const rightPorts: Array<{ id: string; kind: WorkflowAspectKind; count: number }> = [];
  if (hasSkills) rightPorts.push({ id: 'out:skills', kind: 'skills', count: cap!.skills.length });
  if (hasApi) rightPorts.push({ id: 'out:api', kind: 'api', count: cap!.endpoints.length });
  if (hasMcp) rightPorts.push({ id: 'out:mcp', kind: 'mcp', count: cap!.mcpServers.length });
  if (hasScripts) rightPorts.push({ id: 'out:scripts', kind: 'scripts', count: cap!.scripts.length });

  return (
    <div
      data-node-id={node.id}
      data-capability-slug={node.capabilitySlug}
      className="relative w-full h-full rounded-sm cursor-grab active:cursor-grabbing select-none"
      style={{
        backgroundColor: fill,
        border: `${selected ? '2px' : '1.5px'} solid ${stroke}`,
        boxShadow: selected ? '0 0 0 2px rgba(223, 107, 59, 0.3)' : '0 8px 20px rgba(0,0,0,0.4)',
      }}
    >
      {/* Left Aspect Input Handles */}
      {leftPorts.map((port, idx) => {
        const top = getPortTopPercent(idx, leftPorts.length);
        const meta = ASPECT_META[port.kind];
        return (
          <React.Fragment key={port.id}>
            <Handle
              id={port.id}
              type="target"
              position={Position.Left}
              style={{
                top: `${top}%`,
                backgroundColor: meta.color,
                borderColor: fill,
              }}
              className="!w-3.5 !h-3.5 !border-2 !rounded-full"
            />
            <span
              className="pointer-events-none absolute left-2.5 -translate-y-1/2 font-mono text-[9px] font-semibold uppercase tracking-tight"
              style={{ top: `${top}%`, color: meta.color }}
            >
              {meta.label} ({port.count})
            </span>
          </React.Fragment>
        );
      })}

      {/* Center Body */}
      <div className="w-full h-full flex flex-col justify-between px-16 py-3.5">
        <div
          className="flex items-center gap-1.5 font-mono text-[10px] font-semibold uppercase tracking-wider"
          style={{ color: palette.mutedColor }}
        >
          <Cpu className="w-3.5 h-3.5 shrink-0 text-[#DF6B3B]" />
          <span className="truncate">{node.capabilitySlug}</span>
        </div>

        <div className="my-auto space-y-1">
          <h3
            className="font-display text-sm font-bold leading-snug line-clamp-2"
            style={{ color: palette.titleColor }}
          >
            {node.label || cap?.name || node.capabilitySlug}
          </h3>
          {cap?.description && (
            <p
              className="text-[10px] leading-snug line-clamp-2"
              style={{ color: palette.bodyColor }}
            >
              {cap.description}
            </p>
          )}
        </div>

        <div
          className="pt-1.5 border-t font-mono text-[9px] flex items-center justify-between gap-2"
          style={{ borderColor: palette.dividerColor, color: palette.mutedColor }}
        >
          <span>Drag handle to split</span>
          <span>{cap?.status || 'active'}</span>
        </div>
      </div>

      {/* Right Aspect Output Handles */}
      {rightPorts.map((port, idx) => {
        const top = getPortTopPercent(idx, rightPorts.length);
        const meta = ASPECT_META[port.kind];
        return (
          <React.Fragment key={port.id}>
            <span
              className="pointer-events-none absolute right-2.5 -translate-y-1/2 font-mono text-[9px] font-semibold uppercase tracking-tight text-right"
              style={{ top: `${top}%`, color: meta.color }}
            >
              {meta.label} ({port.count})
            </span>
            <Handle
              id={port.id}
              type="source"
              position={Position.Right}
              style={{
                top: `${top}%`,
                backgroundColor: meta.color,
                borderColor: fill,
              }}
              className="!w-3.5 !h-3.5 !border-2 !rounded-full"
            />
          </React.Fragment>
        );
      })}
    </div>
  );
});

function AspectIcon({ kind, color }: { kind: WorkflowAspectKind; color: string }) {
  const props = { className: 'w-3.5 h-3.5 shrink-0', style: { color } };
  if (kind === 'mcp') return <Server {...props} />;
  if (kind === 'api') return <Globe {...props} />;
  if (kind === 'scripts') return <Terminal {...props} />;
  if (kind === 'repo') return <FolderGit2 {...props} />;
  return <BookOpen {...props} />;
}

/**
 * Spawned Aspect Sub-Node (from dragging out a capability handle):
 * - For skills: displays selected skill(s) and their skill text/instructions.
 * - For scripts / API / MCP / repo: exposes specific input parameter handles (left)
 *   and output handles (right) so capabilities can be chained together.
 */
export const CapabilityAspectNode = React.memo(function CapabilityAspectNode({
  data,
  selected,
}: NodeProps) {
  const node = data as unknown as EnrichedCapabilityAspectNodeData;
  const fill = node.customBodyColor || DEFAULT_NODE_BODY_COLORS.capability_aspect;
  const palette = getContrastTextPalette(fill);
  const meta = ASPECT_META[node.aspectKind];
  const stroke = selected ? '#F7F3EC' : meta.color;

  const inputs = node.inputs && node.inputs.length > 0 ? node.inputs : [];
  const outputs = node.outputs && node.outputs.length > 0 ? node.outputs : [];

  const isSkillNode = node.aspectKind === 'skills';
  const leftHandleLabels = isSkillNode
    ? ['ref']
    : inputs.length > 0
      ? inputs.slice(0, 4)
      : ['in'];
  const rightHandleLabels = isSkillNode
    ? ['skill']
    : outputs.length > 0
      ? outputs.slice(0, 4)
      : ['out'];

  return (
    <div
      data-node-id={node.id}
      data-aspect-kind={node.aspectKind}
      className="relative w-full h-full rounded-sm cursor-grab active:cursor-grabbing select-none"
      style={{
        backgroundColor: fill,
        border: `${selected ? '2px' : '1.5px'} solid ${stroke}`,
        boxShadow: selected ? `0 0 0 2px ${meta.color}44` : '0 6px 16px rgba(0,0,0,0.35)',
      }}
    >
      {/* Left Handles (inputs / parent connection) */}
      {leftHandleLabels.map((label, idx) => {
        const top = getPortTopPercent(idx, leftHandleLabels.length);
        const handleId = isSkillNode ? 'in-0' : inputs.length > 0 ? `param-in:${label}` : 'in-0';
        return (
          <React.Fragment key={`${handleId}-${idx}`}>
            <Handle
              id={handleId}
              type="target"
              position={Position.Left}
              style={{
                top: `${top}%`,
                backgroundColor: meta.color,
                borderColor: fill,
              }}
              className="!w-3 !h-3 !border-2 !rounded-full"
            />
            <span
              className="pointer-events-none absolute left-2 -translate-y-1/2 font-mono text-[8px] font-semibold uppercase tracking-tight max-w-[52px] truncate"
              style={{ top: `${top}%`, color: meta.color }}
              title={label}
            >
              {label}
            </span>
          </React.Fragment>
        );
      })}

      {/* Center Content */}
      <div className="w-full h-full flex flex-col justify-between px-14 py-3">
        <div
          className="flex items-center justify-between gap-1.5 font-mono text-[9px] font-semibold uppercase tracking-wider"
          style={{ color: meta.color }}
        >
          <span className="inline-flex items-center gap-1 truncate">
            <AspectIcon kind={node.aspectKind} color={meta.color} />
            <span>
              {meta.label} · {node.direction}
            </span>
          </span>
        </div>

        <div className="my-auto space-y-1 overflow-hidden">
          <h4
            className="font-display text-xs font-bold leading-snug line-clamp-1"
            style={{ color: palette.titleColor }}
          >
            {node.title}
          </h4>

          {isSkillNode ? (
            <div
              className="text-[10px] leading-snug line-clamp-4 font-mono whitespace-pre-wrap"
              style={{ color: palette.bodyColor }}
            >
              {node.selectedItems
                .map((item) => item.text || item.detail || item.label)
                .filter(Boolean)
                .join('\n---\n')}
            </div>
          ) : (
            <div className="space-y-0.5">
              {node.selectedItems.slice(0, 2).map((item) => (
                <div
                  key={item.id}
                  className="text-[10px] font-mono truncate"
                  style={{ color: palette.bodyColor }}
                  title={item.detail || item.label}
                >
                  {item.label}
                </div>
              ))}
              {node.selectedItems.length > 2 && (
                <div className="text-[9px] font-mono" style={{ color: palette.mutedColor }}>
                  +{node.selectedItems.length - 2} more
                </div>
              )}
            </div>
          )}
        </div>

        <div
          className="pt-1 border-t font-mono text-[9px] truncate"
          style={{ borderColor: palette.dividerColor, color: palette.mutedColor }}
        >
          {node.capabilitySlug}
        </div>
      </div>

      {/* Right Handles (outputs) */}
      {rightHandleLabels.map((label, idx) => {
        const top = getPortTopPercent(idx, rightHandleLabels.length);
        const handleId = isSkillNode ? 'out-0' : outputs.length > 0 ? `param-out:${label}` : 'out-0';
        return (
          <React.Fragment key={`${handleId}-${idx}`}>
            <span
              className="pointer-events-none absolute right-2 -translate-y-1/2 font-mono text-[8px] font-semibold uppercase tracking-tight text-right max-w-[52px] truncate"
              style={{ top: `${top}%`, color: meta.color }}
              title={label}
            >
              {label}
            </span>
            <Handle
              id={handleId}
              type="source"
              position={Position.Right}
              style={{
                top: `${top}%`,
                backgroundColor: meta.color,
                borderColor: fill,
              }}
              className="!w-3 !h-3 !border-2 !rounded-full"
            />
          </React.Fragment>
        );
      })}
    </div>
  );
});

/**
 * Callable Sub-Workflow Node inside another Workflow:
 * - Exposes workflow input/output handles derived from the child workflow's nodes.
 * - Double-clicking enters the referenced child workflow.
 */
export const SubWorkflowCallNode = React.memo(function SubWorkflowCallNode({
  data,
  selected,
}: NodeProps) {
  const node = data as unknown as EnrichedSubWorkflowNodeData;
  const fill = node.customBodyColor || DEFAULT_NODE_BODY_COLORS.sub_workflow;
  const palette = getContrastTextPalette(fill);
  const accent = '#A78BFA';
  const stroke = selected ? '#F7F3EC' : accent;

  const inputPorts =
    node.inputPorts && node.inputPorts.length > 0
      ? node.inputPorts
      : [{ id: 'wf-in:input', label: 'Input', kind: 'workflow' as const }];
  const outputPorts =
    node.outputPorts && node.outputPorts.length > 0
      ? node.outputPorts
      : [{ id: 'wf-out:output', label: 'Output', kind: 'workflow' as const }];

  return (
    <div
      data-node-id={node.id}
      data-target-workflow-id={node.targetWorkflowId}
      className="relative w-full h-full rounded-sm cursor-grab active:cursor-grabbing select-none"
      style={{
        backgroundColor: fill,
        border: `${selected ? '2px' : '1.5px'} solid ${stroke}`,
        boxShadow: selected ? '0 0 0 2px rgba(167, 139, 250, 0.35)' : '0 8px 20px rgba(0,0,0,0.4)',
      }}
    >
      {inputPorts.map((port, idx) => {
        const top = getPortTopPercent(idx, inputPorts.length);
        const color = port.kind === 'workflow' ? accent : ASPECT_META[port.kind].color;
        return (
          <React.Fragment key={port.id}>
            <Handle
              id={port.id}
              type="target"
              position={Position.Left}
              style={{
                top: `${top}%`,
                backgroundColor: color,
                borderColor: fill,
              }}
              className="!w-3.5 !h-3.5 !border-2 !rounded-full"
            />
            <span
              className="pointer-events-none absolute left-2.5 -translate-y-1/2 font-mono text-[8px] font-semibold uppercase tracking-tight max-w-[54px] truncate"
              style={{ top: `${top}%`, color }}
              title={port.label}
            >
              {port.label}
            </span>
          </React.Fragment>
        );
      })}

      <div className="w-full h-full flex flex-col justify-between px-16 py-3">
        <div
          className="flex items-center justify-between gap-1.5 font-mono text-[9px] font-semibold uppercase tracking-wider"
          style={{ color: accent }}
        >
          <span className="inline-flex items-center gap-1 truncate">
            <Workflow className="w-3.5 h-3.5 shrink-0" />
            <span>Sub-Workflow</span>
          </span>
          <span style={{ color: palette.mutedColor }}>
            {node.targetWorkflow?.status || 'active'}
          </span>
        </div>

        <div className="my-auto space-y-1 overflow-hidden">
          <h3
            className="font-display text-sm font-bold leading-snug line-clamp-1"
            style={{ color: palette.titleColor }}
          >
            {node.targetWorkflow?.name || node.label}
          </h3>
          {node.targetWorkflow?.description && (
            <p
              className="text-[10px] leading-snug line-clamp-2"
              style={{ color: palette.bodyColor }}
            >
              {node.targetWorkflow.description}
            </p>
          )}
          <div className="font-mono text-[9px] truncate" style={{ color: palette.mutedColor }}>
            {node.capabilityCount ?? 0} cap · {node.nestedWorkflowCount ?? 0} sub-wf · {node.aspectCount ?? 0} aspects
          </div>
        </div>

        <div
          className="pt-1 border-t font-mono text-[9px] flex items-center justify-between gap-2"
          style={{ borderColor: palette.dividerColor, color: palette.mutedColor }}
        >
          <span>Double-click to open</span>
          <span>Callable</span>
        </div>
      </div>

      {outputPorts.map((port, idx) => {
        const top = getPortTopPercent(idx, outputPorts.length);
        const color = port.kind === 'workflow' ? accent : ASPECT_META[port.kind].color;
        return (
          <React.Fragment key={port.id}>
            <span
              className="pointer-events-none absolute right-2.5 -translate-y-1/2 font-mono text-[8px] font-semibold uppercase tracking-tight text-right max-w-[54px] truncate"
              style={{ top: `${top}%`, color }}
              title={port.label}
            >
              {port.label}
            </span>
            <Handle
              id={port.id}
              type="source"
              position={Position.Right}
              style={{
                top: `${top}%`,
                backgroundColor: color,
                borderColor: fill,
              }}
              className="!w-3.5 !h-3.5 !border-2 !rounded-full"
            />
          </React.Fragment>
        );
      })}
    </div>
  );
});
