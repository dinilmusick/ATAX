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
import type { SubWorkflowPortSpec } from '../utils/workflowComposition';
import { computeNodeTitleLayout, getNodeTitleWrapStyle } from '../utils/nodeTypography';
import { resolveNodeSpriteState, type SpriteRoleKey } from '../utils/spriteIcons';
import { SpriteIcon } from './SpriteIcon';
import { useATAXTheme } from '../theme/ATAXTheme';
import { WORKFLOW_ASPECT_COLORS } from '../utils/handleColors';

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
  mcp: { label: 'MCP', color: WORKFLOW_ASPECT_COLORS.mcp },
  api: { label: 'API', color: WORKFLOW_ASPECT_COLORS.api },
  scripts: { label: 'Scripts', color: WORKFLOW_ASPECT_COLORS.scripts },
  repo: { label: 'Repo', color: WORKFLOW_ASPECT_COLORS.repo },
  skills: { label: 'Skills', color: WORKFLOW_ASPECT_COLORS.skills },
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
  const titleColor = theme.tokens.nodeText;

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
        boxShadow: selected
          ? '0 0 0 2px var(--atax-theme-node-border-selected)'
          : '0 8px 20px rgba(0,0,0,0.28)',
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
                borderColor: 'var(--atax-theme-handle-border)',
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

      {/* Center Body: 50/50 Left Icon + Right Centered Title */}
      {(() => {
        const displayTitle = node.label || cap?.name || node.capabilitySlug;
        const titleLayout = computeNodeTitleLayout({
          title: displayTitle,
          widthPx: Math.round((CAPABILITY_WORKFLOW_NODE_SIZE.width - 128) * 0.52),
          heightPx: CAPABILITY_WORKFLOW_NODE_SIZE.height - 24,
          compact: true,
        });
        return (
          <div className="relative z-10 w-full h-full flex flex-row items-center px-16 py-3">
            <div className="w-[64%] h-full flex items-center justify-center shrink-0 overflow-hidden">
              <SpriteIcon
                packId={node.customIconId}
                fallbackRole="capability"
                state={resolveNodeSpriteState({
                  isActive: Boolean(node.isActive),
                  status: cap?.status === 'deprecated' || cap?.status === 'disabled' ? 'blocked' : 'idle',
                })}
                size={100}
              />
            </div>
            <div className="w-[64%] h-full flex items-center justify-center min-w-0 overflow-hidden pl-2">
              <h3
                className="font-display w-full text-center"
                style={getNodeTitleWrapStyle(titleColor, titleLayout)}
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
                borderColor: 'var(--atax-theme-handle-border)',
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
  const titleColor = theme.tokens.nodeText;
  const meta = ASPECT_META[node.aspectKind];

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
        boxShadow: selected
          ? '0 0 0 2px var(--atax-theme-node-border-selected)'
          : '0 6px 16px rgba(0,0,0,0.25)',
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
                borderColor: 'var(--atax-theme-handle-border)',
              }}
              className="!w-3.5 !h-3.5 !border-2 !rounded-full"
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

      {/* Center Body: 50/50 Left Icon + Right Centered Title */}
      {(() => {
        const titleLayout = computeNodeTitleLayout({
          title: node.title,
          widthPx: Math.round((CAPABILITY_ASPECT_NODE_SIZE.width - 116) * 0.52),
          heightPx: CAPABILITY_ASPECT_NODE_SIZE.height - 24,
          compact: true,
        });
        return (
          <div className="relative z-10 w-full h-full flex flex-row items-center px-15 py-3">
            <div className="w-[64%] h-full flex items-center justify-center shrink-0 overflow-hidden">
              <SpriteIcon
                packId={node.customIconId || aspectDefaultPackId(node.aspectKind)}
                fallbackRole={'capability_aspect' satisfies SpriteRoleKey}
                state={resolveNodeSpriteState({
                  isActive: Boolean(node.isActive),
                  status: node.isActive ? 'active' : 'idle',
                })}
                size={92}
              />
            </div>
            <div className="w-[64%] h-full flex items-center justify-center min-w-0 overflow-hidden pl-2">
              <h4
                className="font-display w-full text-center"
                style={getNodeTitleWrapStyle(titleColor, titleLayout)}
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
                borderColor: 'var(--atax-theme-handle-border)',
              }}
              className="!w-3.5 !h-3.5 !border-2 !rounded-full"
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
  const titleColor = theme.tokens.nodeText;
  const workflowColor = WORKFLOW_ASPECT_COLORS.workflow;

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
        boxShadow: selected
          ? '0 0 0 2px var(--atax-theme-node-border-selected)'
          : '0 8px 20px rgba(0,0,0,0.28)',
      }}
    >
      {inputPorts.map((port, idx) => {
        const top = getPortTopPercent(idx, inputPorts.length);
        const color = port.kind === 'workflow' ? workflowColor : ASPECT_META[port.kind].color;
        return (
          <React.Fragment key={port.id}>
            <Handle
              id={port.id}
              type="target"
              position={Position.Left}
              style={{
                top: `${top}%`,
                backgroundColor: color,
                borderColor: 'var(--atax-theme-handle-border)',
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

      {/* Center Body: 50/50 Left Icon + Right Centered Title */}
      {(() => {
        const displayTitle = node.targetWorkflow?.name || node.label;
        const titleLayout = computeNodeTitleLayout({
          title: displayTitle,
          widthPx: Math.round((SUB_WORKFLOW_NODE_SIZE.width - 128) * 0.52),
          heightPx: SUB_WORKFLOW_NODE_SIZE.height - 24,
          compact: true,
        });
        return (
          <div className="relative z-10 w-full h-full flex flex-row items-center px-16 py-3">
            <div className="w-[64%] h-full flex items-center justify-center shrink-0 overflow-hidden">
              <SpriteIcon
                packId={node.customIconId}
                fallbackRole="sub_workflow"
                state={resolveNodeSpriteState({
                  status: node.targetWorkflow?.status || 'draft',
                })}
                size={92}
              />
            </div>
            <div className="w-[64%] h-full flex items-center justify-center min-w-0 overflow-hidden pl-2">
              <h3
                className="font-display w-full text-center"
                style={getNodeTitleWrapStyle(titleColor, titleLayout)}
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
        const color = port.kind === 'workflow' ? workflowColor : ASPECT_META[port.kind].color;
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
                borderColor: 'var(--atax-theme-handle-border)',
              }}
              className="!w-3.5 !h-3.5 !border-2 !rounded-full"
            />
          </React.Fragment>
        );
      })}
    </div>
  );
});
