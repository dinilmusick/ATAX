import React from 'react';
import { Handle, Position, type NodeProps } from '@xyflow/react';
import { Trash2 } from 'lucide-react';
import { getContrastTextPalette } from '../utils/deadlineHighlight';
import { computeNodeTitleLayout, getNodeTitleWrapStyle } from '../utils/nodeTypography';
import { resolveNodeSpriteState } from '../utils/spriteIcons';
import { SpriteIcon } from './SpriteIcon';
import { useATAXTheme } from '../theme/ATAXTheme';
import { HANDLE_ROLE_COLORS } from '../utils/handleColors';
import { Button } from './ui/Button';
import { OrbitingTagGlobes } from './OrbitingTagGlobes';

export const ATTACHED_CAPABILITY_NODE_SIZE = { width: 210, height: 108 };

export interface AttachedCapabilityNodeData extends Record<string, unknown> {
  id: string;
  scopeKey: string;
  kind: 'capability' | 'workflow';
  targetId: string;
  targetSlug?: string;
  title: string;
  description?: string;
  usageCount?: number;
  isActive?: boolean;
  hideHandles?: boolean;
  workflowStatus?: 'idle' | 'running' | 'success' | 'error' | 'blocked_eval';
  lastOutputPreview?: string | null;
  lastError?: string | null;
  customBodyColor?: string;
  customIconId?: string;
  domainTags?: string[];
  tagAnglesRad?: Record<string, number>;
  animationSeed?: number;
  isAmbientSemantic?: boolean;
  onDelete?: (id: string) => void;
}

export const AttachedCapabilityNode = React.memo(function AttachedCapabilityNode({
  data,
  selected,
}: NodeProps) {
  const { theme } = useATAXTheme();
  const item = data as unknown as AttachedCapabilityNodeData;
  const isWorkflow = item.kind === 'workflow';
  const isActive = Boolean(item.isActive);
  const hasUsage = typeof item.usageCount === 'number';
  const usageCount = item.usageCount ?? 0;
  const spriteState = resolveNodeSpriteState({
    isActive,
    status: isActive ? 'active' : 'idle',
  });
  const handleColor = isWorkflow
    ? HANDLE_ROLE_COLORS.attachedWorkflow
    : HANDLE_ROLE_COLORS.attachedCapability;
  const palette = {
    ...getContrastTextPalette(theme.tokens.nodeCapability),
    titleColor: theme.tokens.nodeText,
  };
  const titleLayout = computeNodeTitleLayout({
    title: item.title,
    widthPx: Math.round((ATTACHED_CAPABILITY_NODE_SIZE.width - 28) * 0.52),
    heightPx: ATTACHED_CAPABILITY_NODE_SIZE.height - 20,
    compact: true,
  });

  return (
    <div
      data-node-id={item.id}
      data-node-shape="attached-capability"
      data-testid={`attached-capability-${item.id}`}
      data-active-usage={isActive ? 'true' : 'false'}
      data-usage-count={hasUsage ? usageCount : undefined}
      style={{
        boxShadow: isActive
          ? undefined
          : selected
            ? '0 0 0 2px var(--atax-theme-node-border-selected), 0 8px 24px rgba(0,0,0,0.35)'
            : '0 4px 12px rgba(0,0,0,0.22)',
      }}
      data-ambient-semantic={item.isAmbientSemantic ? 'true' : 'false'}
      className={`group relative w-[210px] h-[108px] rounded-lg border transition-all select-none ${
        item.isAmbientSemantic ? 'cursor-default' : 'cursor-grab active:cursor-grabbing'
      } ${isActive ? 'atax-usage-glow' : ''}`}
    >
      {Array.isArray(item.domainTags) && item.domainTags.length > 0 && (
        <OrbitingTagGlobes
          tags={item.domainTags}
          tagAnglesRad={item.tagAnglesRad}
          animationSeed={item.animationSeed}
          accentColor={item.customBodyColor || handleColor}
          radiusX={Math.round(ATTACHED_CAPABILITY_NODE_SIZE.width * 0.5 + 18)}
          radiusY={Math.round(ATTACHED_CAPABILITY_NODE_SIZE.height * 0.5 + 18)}
          compact
        />
      )}
      {hasUsage && (
        <span
          data-testid="capability-usage-count"
          title={`Used ${usageCount} ${usageCount === 1 ? 'time' : 'times'} in task lifetime`}
          style={{
            backgroundColor: palette.trackBg,
            borderColor: isActive ? HANDLE_ROLE_COLORS.evalPass : palette.dividerColor,
            color: usageCount > 0 || isActive ? palette.titleColor : palette.mutedColor,
          }}
          className="absolute top-1.5 left-2 z-20 inline-flex items-center gap-1 px-1.5 py-0.5 rounded-xs font-mono text-[9px] font-bold tabular-nums border"
        >
          {isActive && (
            <span
              className="w-1.5 h-1.5 rounded-full atax-activity-pulse"
              style={{ backgroundColor: HANDLE_ROLE_COLORS.evalPass }}
            />
          )}
          <span>{usageCount}×</span>
        </span>
      )}

      {isActive && (
        <span
          style={{
            backgroundColor: palette.trackBg,
            borderColor: HANDLE_ROLE_COLORS.evalPass,
            color: palette.titleColor,
          }}
          className="absolute top-1.5 right-2 z-20 px-1 py-px rounded-xs border font-mono text-[8px] font-bold uppercase tracking-wider"
        >
          Live
        </span>
      )}

      {!item.isAmbientSemantic && item.onDelete && (
        <Button
          variant="ghost"
          size="icon2xs"
          onClick={(e) => {
            e.stopPropagation();
            item.onDelete?.(item.id);
          }}
          style={{ color: palette.mutedColor }}
          className={`absolute top-1.5 ${isActive ? 'right-11' : 'right-1.5'} z-20 opacity-0 group-hover:opacity-100 hover:opacity-100 hover:bg-transparent transition-opacity`}
          aria-label={`Remove ${item.title}`}
          title="Remove"
        >
          <Trash2 size={13} />
        </Button>
      )}

      <div className="relative z-10 w-full h-full flex flex-row items-center px-3 py-2">
        <div className="w-[64%] h-full flex items-center justify-center shrink-0 overflow-hidden">
          <SpriteIcon
            packId={item.customIconId}
            fallbackRole={isWorkflow ? 'sub_workflow' : 'attached_capability'}
            state={spriteState}
            size={88}
          />
        </div>
        <div className="w-[64%] h-full flex items-center justify-center min-w-0 overflow-hidden pl-1.5">
          <span
            title={item.title}
            className="font-display w-full text-center"
            style={getNodeTitleWrapStyle(palette.titleColor, titleLayout)}
          >
            {item.title}
          </span>
        </div>
      </div>

      {/* Left handles: Execution Input (⚡) + Data Input */}
      {!item.hideHandles && (
        <>
          <Handle
            type="target"
            position={Position.Left}
            id="exec-in"
            title="Execution Input (⚡)"
            style={{
              top: '28%',
              backgroundColor: HANDLE_ROLE_COLORS.execPin,
              borderColor: 'var(--atax-theme-handle-border)',
            }}
            className="!w-3.5 !h-3.5 !border-2 !rounded-xs !-left-1.5 transition-transform hover:!scale-125 cursor-crosshair"
          />
          <Handle
            type="target"
            position={Position.Left}
            id="in-data:any"
            title="Capability Data Input (any)"
            style={{
              top: '72%',
              backgroundColor: handleColor,
              borderColor: 'var(--atax-theme-handle-border)',
            }}
            className="!w-3.5 !h-3.5 !border-2 !rounded-full !-left-1.5 transition-transform hover:!scale-125 cursor-crosshair"
          />
        </>
      )}

      {/* Right handles: Execution Output (⚡) + Capability Data Output */}
      {!item.hideHandles && (
        <>
          <Handle
            type="source"
            position={Position.Right}
            id="exec-out"
            title="Execution Output (⚡)"
            style={{
              top: '28%',
              backgroundColor: HANDLE_ROLE_COLORS.execPin,
              borderColor: 'var(--atax-theme-handle-border)',
            }}
            className="!w-3.5 !h-3.5 !border-2 !rounded-xs !-right-1.5 transition-transform hover:!scale-125 cursor-crosshair"
          />
          <Handle
            type="source"
            position={Position.Right}
            id="out-cap:capabilities"
            title="Capability output (connect to downstream node data input or Capabilities port)"
            style={{
              top: '72%',
              backgroundColor: handleColor,
              borderColor: 'var(--atax-theme-handle-border)',
            }}
            className="!w-3.5 !h-3.5 !border-2 !rounded-full !-right-1.5 transition-transform hover:!scale-125 cursor-crosshair"
          />
        </>
      )}

      {item.workflowStatus && item.workflowStatus !== 'idle' && (
        <span
          data-testid={`capability-wf-status-${item.id}`}
          title={item.lastError || item.lastOutputPreview || item.workflowStatus}
          className={`absolute bottom-1.5 left-1/2 -translate-x-1/2 z-20 max-w-[168px] truncate px-1.5 py-0.5 rounded-xs font-mono text-[8px] font-bold uppercase border ${
            item.workflowStatus === 'success'
              ? 'bg-[#064E3B]/90 border-[#34D399]/60 text-[#A7F3D0]'
              : item.workflowStatus === 'error' || item.workflowStatus === 'blocked_eval'
                ? 'bg-[#7F1D1D]/90 border-[#F87171]/60 text-[#FECACA]'
                : 'bg-[#422006]/90 border-[#FACC15]/60 text-[#FEF08A]'
          }`}
        >
          {item.workflowStatus === 'success' && item.lastOutputPreview
            ? `✓ ${item.lastOutputPreview.slice(0, 22)}`
            : item.workflowStatus}
        </span>
      )}
    </div>
  );
});
