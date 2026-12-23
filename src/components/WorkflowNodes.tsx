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


export const STORAGE_VOLUME_NODE_SIZE = { width: 312, height: 176 };

export interface StorageVolumeWorkflowNodeData extends Record<string, unknown> {
  id: string;
  label?: string;
  volumeId: string;
  provider: 'backblaze_b2' | 'cloudflare_r2' | 'remote_macos' | 'remote_linux' | 's3_compatible' | 'supabase_storage' | 'google_drive' | 'custom';
  operation: 'read' | 'write' | 'list' | 'delete';
  permissions: Array<'read' | 'write' | 'list' | 'delete'>;
  path?: string;
  basePath?: string;
  accountAlias?: string | null;
}

const VOLUME_PROVIDER_LABELS: Record<string, string> = {
  backblaze_b2: 'Backblaze B2',
  cloudflare_r2: 'Cloudflare R2',
  remote_macos: 'Remote macOS',
  remote_linux: 'Remote Linux',
  s3_compatible: 'S3 Compatible',
  supabase_storage: 'Supabase Storage',
  google_drive: 'Google Drive',
  custom: 'Custom Volume',
};

export const StorageVolumeWorkflowNode = React.memo(function StorageVolumeWorkflowNode({
  data,
  selected,
}: NodeProps) {
  const item = data as unknown as StorageVolumeWorkflowNodeData;
  const providerLabel = VOLUME_PROVIDER_LABELS[item.provider] || item.provider || 'Storage Volume';
  const perms = Array.isArray(item.permissions) ? item.permissions : [];

  return (
    <div
      data-testid="storage-volume-workflow-node"
      data-volume-id={item.volumeId}
      className={`rounded-xl border bg-slate-950/95 text-slate-100 shadow-lg ${
        selected ? 'border-indigo-400 ring-2 ring-indigo-400/40' : 'border-indigo-800/70'
      }`}
      style={{ width: STORAGE_VOLUME_NODE_SIZE.width, minHeight: STORAGE_VOLUME_NODE_SIZE.height }}
    >
      <Handle type="target" position={Position.Left} className="!h-3 !w-3 !bg-indigo-400" />
      <Handle type="source" position={Position.Right} className="!h-3 !w-3 !bg-emerald-400" />
      <div className="flex items-center justify-between border-b border-slate-800 px-3 py-2">
        <span className="text-[11px] font-semibold uppercase tracking-wide text-indigo-300">
          Storage Volume
        </span>
        <span className="rounded bg-indigo-950 px-1.5 py-0.5 text-[10px] font-medium text-indigo-200 border border-indigo-800/60">
          {providerLabel}
        </span>
      </div>
      <div className="space-y-1.5 px-3 py-2.5">
        <div className="truncate text-sm font-semibold text-white">
          {item.label || item.volumeId}
        </div>
        <div className="truncate font-mono text-[11px] text-slate-400">
          {item.operation || 'read'} · /{item.path || item.basePath || ''}
        </div>
        <div className="flex flex-wrap gap-1 pt-1">
          {perms.map((perm) => (
            <span
              key={perm}
              className={`rounded px-1.5 py-0.5 text-[10px] font-semibold uppercase ${
                perm === 'delete'
                  ? 'bg-rose-950/80 text-rose-300 border border-rose-800/60'
                  : perm === 'write'
                    ? 'bg-amber-950/80 text-amber-300 border border-amber-800/60'
                    : 'bg-emerald-950/80 text-emerald-300 border border-emerald-800/60'
              }`}
            >
              {perm}
            </span>
          ))}
        </div>
        <div className="pt-1 text-[10px] text-slate-500">
          Vault-isolated · no credentials exposed
        </div>
      </div>
    </div>
  );
});

export const HYDRA_DRIVE_NODE_SIZE = { width: 320, height: 196 };

export type HydraNodeOperation = 'overview' | 'read' | 'write' | 'list' | 'search' | 'delete' | 'restore' | 'sync';
export type HydraNodeShardCategory = 'auto' | 'git' | 'bucket' | 'database' | 'physical';

export interface HydraDriveWorkflowNodeData extends Record<string, unknown> {
  id: string;
  label?: string;
  driveId?: string;
  operation: HydraNodeOperation;
  shardCategory: HydraNodeShardCategory;
  shardId?: string | null;
  logicalPath?: string;
  query?: string;
  tags?: string[];
  sensitivity?: 'standard' | 'private_local_only';
  onUpdateNode?: (patch: Partial<HydraDriveWorkflowNodeData>) => void;
}

const HYDRA_CATEGORY_LABELS: Record<HydraNodeShardCategory, string> = {
  auto: 'Auto Route',
  git: 'Git Shard',
  bucket: 'Bucket Shard',
  database: 'Database Shard',
  physical: 'Physical Shard',
};

const HYDRA_OP_LABELS: Record<HydraNodeOperation, string> = {
  overview: 'Overview',
  read: 'Read Asset',
  write: 'Push Asset',
  list: 'List Assets',
  search: 'Search / Resolve',
  delete: 'Tombstone',
  restore: 'Restore',
  sync: 'Sync',
};

export const HydraDriveWorkflowNode = React.memo(function HydraDriveWorkflowNode({
  data,
  selected,
}: NodeProps) {
  const item = data as unknown as HydraDriveWorkflowNodeData;
  const op: HydraNodeOperation = item.operation || 'write';
  const cat: HydraNodeShardCategory = item.shardCategory || 'auto';
  const onUpdate = item.onUpdateNode;

  return (
    <div
      data-testid="hydra-drive-workflow-node"
      data-hydra-operation={op}
      data-hydra-category={cat}
      className={`rounded-xl border bg-slate-950/95 text-slate-100 shadow-lg ${
        selected ? 'border-amber-400 ring-2 ring-amber-400/40' : 'border-amber-800/70'
      }`}
      style={{ width: HYDRA_DRIVE_NODE_SIZE.width, minHeight: HYDRA_DRIVE_NODE_SIZE.height }}
    >
      <Handle type="target" position={Position.Left} className="!h-3 !w-3 !bg-amber-400" />
      <Handle type="source" position={Position.Right} className="!h-3 !w-3 !bg-emerald-400" />
      <div className="flex items-center justify-between border-b border-slate-800 px-3 py-2">
        <span className="text-[11px] font-semibold uppercase tracking-wide text-amber-300">
          Hydrive · Hydra
        </span>
        <span className="rounded bg-amber-950 px-1.5 py-0.5 text-[10px] font-medium text-amber-200 border border-amber-800/60">
          {HYDRA_OP_LABELS[op] || op}
        </span>
      </div>
      <div className="space-y-2 px-3 py-2.5">
        <div className="truncate text-sm font-semibold text-white">
          {item.label || 'Hydrive Asset Node'}
        </div>
        <div className="flex flex-wrap items-center gap-1.5 text-[10px]">
          <span className="rounded bg-slate-900 px-1.5 py-0.5 font-mono text-amber-200 border border-slate-700">
            {HYDRA_CATEGORY_LABELS[cat] || cat}
          </span>
          {item.shardId && (
            <span className="rounded bg-slate-900 px-1.5 py-0.5 font-mono text-sky-300 border border-slate-700 truncate max-w-[140px]">
              {item.shardId}
            </span>
          )}
          {item.sensitivity === 'private_local_only' && (
            <span className="rounded bg-rose-950/80 px-1.5 py-0.5 font-semibold text-rose-200 border border-rose-800/60">
              LOCAL ONLY
            </span>
          )}
        </div>
        {onUpdate ? (
          <div className="grid grid-cols-2 gap-1.5 pt-0.5 nodrag">
            <select
              aria-label="Hydrive operation"
              value={op}
              onChange={(e) => onUpdate({ operation: e.target.value as HydraNodeOperation })}
              className="rounded border border-slate-700 bg-slate-900 px-1.5 py-1 text-[10px] text-slate-200"
            >
              <option value="write">Push Asset</option>
              <option value="read">Read Asset</option>
              <option value="list">List Assets</option>
              <option value="search">Search / Resolve</option>
              <option value="overview">Overview</option>
              <option value="sync">Sync</option>
              <option value="delete">Tombstone</option>
              <option value="restore">Restore</option>
            </select>
            <select
              aria-label="Hydrive shard category"
              value={cat}
              onChange={(e) => onUpdate({ shardCategory: e.target.value as HydraNodeShardCategory })}
              className="rounded border border-slate-700 bg-slate-900 px-1.5 py-1 text-[10px] text-slate-200"
            >
              <option value="auto">Auto Route</option>
              <option value="git">Git Shard</option>
              <option value="bucket">Bucket Shard</option>
              <option value="database">Database Shard</option>
              <option value="physical">Physical Shard</option>
            </select>
          </div>
        ) : (
          <div className="truncate font-mono text-[11px] text-slate-400">
            {item.logicalPath ? `/${item.logicalPath.replace(/^\/+/, '')}` : 'Dynamic path from upstream edge'}
          </div>
        )}
        {onUpdate && (
          <input
            type="text"
            aria-label="Hydrive asset or repo path/query"
            placeholder="Asset path, repo folder, or fuzzy query..."
            value={op === 'search' ? (item.query || '') : (item.logicalPath || '')}
            onChange={(e) =>
              op === 'search'
                ? onUpdate({ query: e.target.value })
                : onUpdate({ logicalPath: e.target.value })
            }
            className="w-full rounded border border-slate-700 bg-slate-900 px-2 py-1 text-[10px] text-slate-200 placeholder-slate-500 nodrag"
          />
        )}
        <div className="pt-0.5 text-[10px] text-slate-500">
          Primary Hydrive · Repo · File · Media · Auto-Mirrored
        </div>
      </div>
    </div>
  );
});


export const FERNA_FURNACE_NODE_SIZE = { width: 320, height: 196 };
export type FernaNodeOperation = 'run' | 'build' | 'attach_repo' | 'exec_script' | 'inspect';

export interface FernaFurnaceWorkflowNodeData extends Record<string, unknown> {
  id: string;
  label?: string;
  furnaceId?: string;
  furnaceName?: string;
  operation: FernaNodeOperation;
  command?: string;
  onUpdateNode?: (patch: Partial<FernaFurnaceWorkflowNodeData>) => void;
}

export const FernaFurnaceWorkflowNode = React.memo(function FernaFurnaceWorkflowNode({
  data,
  selected,
}: NodeProps) {
  const item = data as unknown as FernaFurnaceWorkflowNodeData;
  const op: FernaNodeOperation = item.operation || 'run';
  const onUpdate = item.onUpdateNode;

  return (
    <div
      data-testid="ferna-furnace-workflow-node"
      data-ferna-operation={op}
      className={`rounded-xl border bg-slate-950/95 text-slate-100 shadow-lg ${
        selected ? 'border-orange-400 ring-2 ring-orange-400/40' : 'border-orange-800/70'
      }`}
      style={{ width: FERNA_FURNACE_NODE_SIZE.width, minHeight: FERNA_FURNACE_NODE_SIZE.height }}
    >
      <Handle id="in:asset" type="target" position={Position.Left} style={{ top: '35%' }} className="!h-3 !w-3 !bg-amber-400" />
      <Handle id="in:context" type="target" position={Position.Left} style={{ top: '68%' }} className="!h-3 !w-3 !bg-purple-400" />
      <Handle id="out:artifact" type="source" position={Position.Right} className="!h-3 !w-3 !bg-orange-400" />
      <div className="flex items-center justify-between border-b border-slate-800 px-3 py-2">
        <span className="text-[11px] font-semibold uppercase tracking-wide text-orange-300">
          Furnace · Ferna
        </span>
        <span className="rounded bg-orange-950 px-1.5 py-0.5 text-[10px] font-medium text-orange-200 border border-orange-800/60">
          {op}
        </span>
      </div>
      <div className="space-y-2 px-3 py-2.5">
        <div className="truncate text-sm font-semibold text-white">
          {item.label || item.furnaceName || 'Ferna Furnace'}
        </div>
        {onUpdate && (
          <div className="space-y-1.5 nodrag">
            <div className="grid grid-cols-2 gap-1.5">
              <select
                aria-label="Furnace operation"
                value={op}
                onChange={(e) => onUpdate({ operation: e.target.value as FernaNodeOperation })}
                className="rounded border border-slate-700 bg-slate-900 px-1.5 py-1 text-[10px] text-slate-200"
              >
                <option value="run">Run / Dev</option>
                <option value="build">Build Artifact</option>
                <option value="attach_repo">Attach Repo</option>
                <option value="exec_script">Exec Script</option>
                <option value="inspect">Inspect</option>
              </select>
              <input
                type="text"
                aria-label="Furnace name or ID"
                placeholder="Furnace ID / name"
                value={item.furnaceName || item.furnaceId || ''}
                onChange={(e) => onUpdate({ furnaceName: e.target.value, furnaceId: e.target.value })}
                className="rounded border border-slate-700 bg-slate-900 px-1.5 py-1 text-[10px] text-slate-200 placeholder-slate-500"
              />
            </div>
            <input
              type="text"
              aria-label="Furnace command"
              placeholder="Optional build/run command..."
              value={item.command || ''}
              onChange={(e) => onUpdate({ command: e.target.value })}
              className="w-full rounded border border-slate-700 bg-slate-900 px-2 py-1 text-[10px] text-slate-200 placeholder-slate-500"
            />
          </div>
        )}
        <div className="pt-0.5 text-[10px] text-slate-500">
          Accepts Hydra Repo / Script + Brain Context → Build Artifact
        </div>
      </div>
    </div>
  );
});

export const TERRA_BURROW_NODE_SIZE = { width: 320, height: 196 };
export type TerraNodeOperation = 'deploy' | 'redeploy' | 'health_check' | 'invoke' | 'restart' | 'pause' | 'resume' | 'inspect';

export interface TerraBurrowWorkflowNodeData extends Record<string, unknown> {
  id: string;
  label?: string;
  burrowId?: string;
  burrowName?: string;
  operation: TerraNodeOperation;
  onUpdateNode?: (patch: Partial<TerraBurrowWorkflowNodeData>) => void;
}

export const TerraBurrowWorkflowNode = React.memo(function TerraBurrowWorkflowNode({
  data,
  selected,
}: NodeProps) {
  const item = data as unknown as TerraBurrowWorkflowNodeData;
  const op: TerraNodeOperation = item.operation || 'deploy';
  const onUpdate = item.onUpdateNode;

  return (
    <div
      data-testid="terra-burrow-workflow-node"
      data-terra-operation={op}
      className={`rounded-xl border bg-slate-950/95 text-slate-100 shadow-lg ${
        selected ? 'border-emerald-400 ring-2 ring-emerald-400/40' : 'border-emerald-800/70'
      }`}
      style={{ width: TERRA_BURROW_NODE_SIZE.width, minHeight: TERRA_BURROW_NODE_SIZE.height }}
    >
      <Handle id="in:deployable" type="target" position={Position.Left} style={{ top: '35%' }} className="!h-3 !w-3 !bg-orange-400" />
      <Handle id="in:context" type="target" position={Position.Left} style={{ top: '68%' }} className="!h-3 !w-3 !bg-purple-400" />
      <Handle id="out:deployment" type="source" position={Position.Right} className="!h-3 !w-3 !bg-emerald-400" />
      <div className="flex items-center justify-between border-b border-slate-800 px-3 py-2">
        <span className="text-[11px] font-semibold uppercase tracking-wide text-emerald-300">
          Burrow · Terra
        </span>
        <span className="rounded bg-emerald-950 px-1.5 py-0.5 text-[10px] font-medium text-emerald-200 border border-emerald-800/60">
          {op}
        </span>
      </div>
      <div className="space-y-2 px-3 py-2.5">
        <div className="truncate text-sm font-semibold text-white">
          {item.label || item.burrowName || 'Terra Burrow'}
        </div>
        {onUpdate && (
          <div className="grid grid-cols-2 gap-1.5 nodrag">
            <select
              aria-label="Burrow operation"
              value={op}
              onChange={(e) => onUpdate({ operation: e.target.value as TerraNodeOperation })}
              className="rounded border border-slate-700 bg-slate-900 px-1.5 py-1 text-[10px] text-slate-200"
            >
              <option value="deploy">Deploy</option>
              <option value="redeploy">Redeploy</option>
              <option value="health_check">Health Check</option>
              <option value="invoke">Invoke App</option>
              <option value="restart">Restart</option>
              <option value="pause">Pause</option>
              <option value="resume">Resume</option>
              <option value="inspect">Inspect</option>
            </select>
            <input
              type="text"
              aria-label="Burrow name or ID"
              placeholder="Burrow ID / name"
              value={item.burrowName || item.burrowId || ''}
              onChange={(e) => onUpdate({ burrowName: e.target.value, burrowId: e.target.value })}
              className="rounded border border-slate-700 bg-slate-900 px-1.5 py-1 text-[10px] text-slate-200 placeholder-slate-500"
            />
          </div>
        )}
        <div className="pt-0.5 text-[10px] text-slate-500">
          Accepts Hydra Repo / Furnace Build → Live Deployment
        </div>
      </div>
    </div>
  );
});

export const BRAIN_CONTEXT_NODE_SIZE = { width: 320, height: 184 };
export type BrainNodeOperation = 'get_context' | 'viewport' | 'search_memory' | 'store_memory';

export interface BrainContextWorkflowNodeData extends Record<string, unknown> {
  id: string;
  label?: string;
  brainId?: string;
  operation: BrainNodeOperation;
  query?: string;
  onUpdateNode?: (patch: Partial<BrainContextWorkflowNodeData>) => void;
}

export const BrainContextWorkflowNode = React.memo(function BrainContextWorkflowNode({
  data,
  selected,
}: NodeProps) {
  const item = data as unknown as BrainContextWorkflowNodeData;
  const op: BrainNodeOperation = item.operation || 'get_context';
  const onUpdate = item.onUpdateNode;

  return (
    <div
      data-testid="brain-context-workflow-node"
      data-brain-operation={op}
      className={`rounded-xl border bg-slate-950/95 text-slate-100 shadow-lg ${
        selected ? 'border-purple-400 ring-2 ring-purple-400/40' : 'border-purple-800/70'
      }`}
      style={{ width: BRAIN_CONTEXT_NODE_SIZE.width, minHeight: BRAIN_CONTEXT_NODE_SIZE.height }}
    >
      <Handle id="in:query" type="target" position={Position.Left} className="!h-3 !w-3 !bg-sky-400" />
      <Handle id="out:context" type="source" position={Position.Right} className="!h-3 !w-3 !bg-purple-400" />
      <div className="flex items-center justify-between border-b border-slate-800 px-3 py-2">
        <span className="text-[11px] font-semibold uppercase tracking-wide text-purple-300">
          Brain · Context
        </span>
        <span className="rounded bg-purple-950 px-1.5 py-0.5 text-[10px] font-medium text-purple-200 border border-purple-800/60">
          {op}
        </span>
      </div>
      <div className="space-y-2 px-3 py-2.5">
        <div className="truncate text-sm font-semibold text-white">
          {item.label || item.brainId || 'Working Brain Context'}
        </div>
        {onUpdate && (
          <div className="space-y-1.5 nodrag">
            <div className="grid grid-cols-2 gap-1.5">
              <select
                aria-label="Brain operation"
                value={op}
                onChange={(e) => onUpdate({ operation: e.target.value as BrainNodeOperation })}
                className="rounded border border-slate-700 bg-slate-900 px-1.5 py-1 text-[10px] text-slate-200"
              >
                <option value="get_context">Get Context</option>
                <option value="viewport">Focal Viewport</option>
                <option value="search_memory">Search Memory</option>
                <option value="store_memory">Store Memory</option>
              </select>
              <input
                type="text"
                aria-label="Brain ID"
                placeholder="Brain ID (optional)"
                value={item.brainId || ''}
                onChange={(e) => onUpdate({ brainId: e.target.value })}
                className="rounded border border-slate-700 bg-slate-900 px-1.5 py-1 text-[10px] text-slate-200 placeholder-slate-500"
              />
            </div>
            <input
              type="text"
              aria-label="Brain context query"
              placeholder="Context / memory query..."
              value={item.query || ''}
              onChange={(e) => onUpdate({ query: e.target.value })}
              className="w-full rounded border border-slate-700 bg-slate-900 px-2 py-1 text-[10px] text-slate-200 placeholder-slate-500"
            />
          </div>
        )}
        <div className="pt-0.5 text-[10px] text-slate-500">
          Feeds canonical Brain context into Hydra, Furnace & Terra
        </div>
      </div>
    </div>
  );
});

export const REMOTE_WORKFLOW_NODE_SIZE = { width: 324, height: 224 };

export interface RemoteWorkflowNodeData {
  id: string;
  label: string;
  workerId: string;
  os: string;
  availability: string;
  operation: 'discover_workflows' | 'execute_workflow' | 'execute_global_workflow' | 'automation_execute';
  workflowName: string;
  capabilities?: string[];
  inputSchema?: Record<string, unknown> | null;
  outputSchema?: Record<string, unknown> | null;
  inputsJson?: string;
  lastResultSummary?: string | null;
  lastStatus?: 'idle' | 'running' | 'completed' | 'failed';
  onUpdateNode?: (patch: Partial<RemoteWorkflowNodeData>) => void;
  onExecuteNode?: () => void;
  [key: string]: unknown;
}

export const RemoteWorkflowNode = React.memo(function RemoteWorkflowNode({
  data,
  selected,
}: NodeProps) {
  const item = data as unknown as RemoteWorkflowNodeData;
  const op = item.operation || 'execute_workflow';
  const onUpdate = item.onUpdateNode;
  const isOnline = item.availability === 'available' || item.availability === 'idle';
  const inputKeys =
    item.inputSchema && typeof item.inputSchema === 'object' && 'properties' in item.inputSchema
      ? Object.keys((item.inputSchema as { properties?: Record<string, unknown> }).properties || {})
      : [];

  return (
    <div
      data-testid="remote-workflow-node"
      data-worker-id={item.workerId}
      data-remote-workflow={item.workflowName}
      className={`rounded-xl border bg-slate-950/95 text-slate-100 shadow-lg ${
        selected ? 'border-cyan-400 ring-2 ring-cyan-400/40' : 'border-cyan-800/70'
      }`}
      style={{ width: REMOTE_WORKFLOW_NODE_SIZE.width, minHeight: REMOTE_WORKFLOW_NODE_SIZE.height }}
    >
      <Handle id="in" type="target" position={Position.Left} className="!h-3 !w-3 !bg-sky-400" />
      <Handle id="out" type="source" position={Position.Right} className="!h-3 !w-3 !bg-cyan-400" />
      <div className="flex items-center justify-between border-b border-slate-800 px-3 py-2">
        <span className="text-[11px] font-semibold uppercase tracking-wide text-cyan-300">
          Remote · {item.os || 'device'}
        </span>
        <span
          className={`rounded px-1.5 py-0.5 text-[10px] font-medium border ${
            isOnline
              ? 'bg-emerald-950/80 text-emerald-200 border-emerald-700/60'
              : 'bg-amber-950/80 text-amber-200 border-amber-700/60'
          }`}
        >
          {item.availability || 'unknown'}
        </span>
      </div>
      <div className="space-y-2 px-3 py-2.5">
        <div className="truncate text-sm font-semibold text-white">{item.label || item.workflowName || item.workerId}</div>
        <div className="flex items-center justify-between text-[10px] font-mono text-slate-400">
          <span className="truncate">{item.workerId}</span>
          <span>{(item.capabilities || []).length} caps</span>
        </div>
        {inputKeys.length > 0 && (
          <div className="text-[10px] font-mono text-cyan-300/90 truncate">
            inputs: {inputKeys.join(', ')}
          </div>
        )}
        {onUpdate && (
          <div className="space-y-1.5 nodrag">
            <input
              type="text"
              aria-label="Remote workflow name"
              placeholder="Remote workflow name..."
              value={item.workflowName || ''}
              onChange={(e) => onUpdate({ workflowName: e.target.value })}
              className="w-full rounded border border-slate-700 bg-slate-900 px-2 py-1 text-[10px] text-slate-200 placeholder-slate-500"
            />
            <input
              type="text"
              aria-label="Remote workflow inputs JSON"
              placeholder='{"title":"...","body":"..."}'
              value={item.inputsJson || '{}'}
              onChange={(e) => onUpdate({ inputsJson: e.target.value })}
              className="w-full rounded border border-slate-700 bg-slate-900 px-2 py-1 text-[10px] font-mono text-slate-200 placeholder-slate-500"
            />
          </div>
        )}
        {item.onExecuteNode && (
          <button
            type="button"
            onClick={item.onExecuteNode}
            disabled={item.lastStatus === 'running'}
            className="nodrag w-full rounded bg-cyan-700/80 hover:bg-cyan-600 disabled:opacity-50 px-2 py-1 text-[11px] font-medium text-white cursor-pointer"
          >
            {item.lastStatus === 'running' ? 'Executing on Remote...' : `Execute ${op}`}
          </button>
        )}
        {item.lastResultSummary && (
          <div className="rounded bg-slate-900/90 border border-slate-800 px-2 py-1 text-[10px] font-mono text-slate-300 truncate">
            {item.lastResultSummary}
          </div>
        )}
      </div>
    </div>
  );
});
