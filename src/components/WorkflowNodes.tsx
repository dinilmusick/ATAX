import React from 'react';
import { Handle, Position, type NodeProps } from '@xyflow/react';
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
import { computeNodeTitleLayout, getNodeTitleWrapStyle } from '../utils/nodeTypography';
import { resolveNodeSpriteState, type SpriteRoleKey } from '../utils/spriteIcons';
import { SpriteIcon } from './SpriteIcon';
import { resolveThemedNodeColor, useATAXTheme } from '../theme/ATAXTheme';

export const CAPABILITY_WORKFLOW_NODE_SIZE = { width: 320, height: 196 };
export const CAPABILITY_ASPECT_NODE_SIZE = { width: 292, height: 176 };
export const SUB_WORKFLOW_NODE_SIZE = { width: 304, height: 176 };

export interface EnrichedCapabilityWorkflowNodeData extends WorkflowCapabilityNodeItem {
  capability?: CapabilityRecord;
  customBodyColor?: string;
  customIconId?: string;
  isActive?: boolean;
  [key: string]: unknown;
}

export interface EnrichedCapabilityAspectNodeData extends WorkflowAspectNodeItem {
  customBodyColor?: string;
  customIconId?: string;
  isActive?: boolean;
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
  customIconId?: string;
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
  const { theme } = useATAXTheme();
  const node = data as unknown as EnrichedCapabilityWorkflowNodeData;
  const cap = node.capability;
  const fill = resolveThemedNodeColor(
    node.customBodyColor,
    DEFAULT_NODE_BODY_COLORS.capability,
    theme.tokens.nodeCapability
  );
  const palette = getContrastTextPalette(fill);
  const stroke = selected ? 'var(--atax-theme-node-border-selected)' : 'var(--atax-theme-node-border)';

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
      data-node-shape="workflow-capability"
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

      {/* Center Body: 2/3 Icon + 1/3 Dynamic Wrapping Title */}
      {(() => {
        const displayTitle = node.label || cap?.name || node.capabilitySlug;
        const titleLayout = computeNodeTitleLayout({
          title: displayTitle,
          widthPx: CAPABILITY_WORKFLOW_NODE_SIZE.width - 112,
          heightPx: CAPABILITY_WORKFLOW_NODE_SIZE.height,
        });
        return (
          <div className="relative z-10 w-full h-full flex flex-col items-center justify-between px-14 py-3 text-center">
            <div className="flex-[2] flex items-center justify-center min-h-0">
              <SpriteIcon
                packId={node.customIconId}
                fallbackRole="capability"
                state={resolveNodeSpriteState({
                  isActive: Boolean(node.isActive),
                  status: cap?.status === 'deprecated' || cap?.status === 'disabled' ? 'blocked' : 'idle',
                })}
                size={52}
              />
            </div>
            <div className="flex-1 flex items-center justify-center w-full min-h-0">
              <h3
                className="font-display w-full text-center"
                style={getNodeTitleWrapStyle(palette.titleColor, titleLayout)}
                title={displayTitle}
              >
                {displayTitle}
              </h3>
            </div>
          </div>
        );
      })()}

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

function aspectDefaultPackId(kind: WorkflowAspectKind): string {
  if (kind === 'mcp') return 'system-core';
  if (kind === 'api') return 'vision-beacon';
  if (kind === 'scripts') return 'flame-forge';
  if (kind === 'repo') return 'gear-engine';
  return 'magic-orb';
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
  const { theme } = useATAXTheme();
  const node = data as unknown as EnrichedCapabilityAspectNodeData;
  const fill = resolveThemedNodeColor(
    node.customBodyColor,
    DEFAULT_NODE_BODY_COLORS.capability_aspect,
    theme.tokens.nodeCapability
  );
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
      data-node-shape="workflow-aspect"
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

      {/* Center Body: 2/3 Icon + 1/3 Dynamic Wrapping Title */}
      {(() => {
        const titleLayout = computeNodeTitleLayout({
          title: node.title,
          widthPx: CAPABILITY_ASPECT_NODE_SIZE.width - 104,
          heightPx: CAPABILITY_ASPECT_NODE_SIZE.height,
          compact: true,
        });
        return (
          <div className="relative z-10 w-full h-full flex flex-col items-center justify-between px-13 py-3 text-center">
            <div className="flex-[2] flex items-center justify-center min-h-0">
              <SpriteIcon
                packId={node.customIconId || aspectDefaultPackId(node.aspectKind)}
                fallbackRole={'capability_aspect' satisfies SpriteRoleKey}
                state={resolveNodeSpriteState({
                  isActive: Boolean(node.isActive),
                  status: node.isActive ? 'active' : 'idle',
                })}
                size={48}
              />
            </div>
            <div className="flex-1 flex items-center justify-center w-full min-h-0">
              <h4
                className="font-display w-full text-center"
                style={getNodeTitleWrapStyle(palette.titleColor, titleLayout)}
                title={node.title}
              >
                {node.title}
              </h4>
            </div>
          </div>
        );
      })()}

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
  const { theme } = useATAXTheme();
  const node = data as unknown as EnrichedSubWorkflowNodeData;
  const fill = resolveThemedNodeColor(
    node.customBodyColor,
    DEFAULT_NODE_BODY_COLORS.sub_workflow,
    theme.tokens.nodeCapability
  );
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
      data-node-shape="sub-workflow"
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

      {/* Center Body: 2/3 Icon + 1/3 Dynamic Wrapping Title */}
      {(() => {
        const displayTitle = node.targetWorkflow?.name || node.label;
        const titleLayout = computeNodeTitleLayout({
          title: displayTitle,
          widthPx: SUB_WORKFLOW_NODE_SIZE.width - 112,
          heightPx: SUB_WORKFLOW_NODE_SIZE.height,
        });
        return (
          <div className="relative z-10 w-full h-full flex flex-col items-center justify-between px-14 py-3 text-center">
            <div className="flex-[2] flex items-center justify-center min-h-0">
              <SpriteIcon
                packId={node.customIconId}
                fallbackRole="sub_workflow"
                state={resolveNodeSpriteState({
                  status: node.targetWorkflow?.status || 'draft',
                })}
                size={48}
              />
            </div>
            <div className="flex-1 flex items-center justify-center w-full min-h-0">
              <h3
                className="font-display w-full text-center"
                style={getNodeTitleWrapStyle(palette.titleColor, titleLayout)}
                title={displayTitle}
              >
                {displayTitle}
              </h3>
            </div>
          </div>
        );
      })()}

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
