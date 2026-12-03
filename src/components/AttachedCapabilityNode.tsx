import React from 'react';
import { Handle, Position, type NodeProps } from '@xyflow/react';
import { Trash2 } from 'lucide-react';
import { DEFAULT_NODE_BODY_COLORS } from '../utils/graphAnnotations';
import { getContrastTextPalette } from '../utils/deadlineHighlight';
import { computeNodeTitleLayout, getNodeTitleWrapStyle } from '../utils/nodeTypography';
import { resolveNodeSpriteState } from '../utils/spriteIcons';
import { SpriteIcon } from './SpriteIcon';
import { resolveThemedNodeColor, useATAXTheme } from '../theme/ATAXTheme';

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
  customBodyColor?: string;
  customIconId?: string;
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
  const accentColor = isActive ? '#2DD4BF' : isWorkflow ? '#A78BFA' : 'var(--atax-theme-accent)';
  const bgColor = resolveThemedNodeColor(
    item.customBodyColor,
    DEFAULT_NODE_BODY_COLORS.attached_capability,
    theme.tokens.nodeCapability
  );
  const palette = getContrastTextPalette(bgColor);
  const titleLayout = computeNodeTitleLayout({
    title: item.title,
    widthPx: ATTACHED_CAPABILITY_NODE_SIZE.width,
    heightPx: ATTACHED_CAPABILITY_NODE_SIZE.height,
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
        backgroundColor: bgColor,
        borderColor: isActive
          ? '#2DD4BF'
          : selected
            ? accentColor
            : 'rgba(255, 255, 255, 0.14)',
        boxShadow: isActive
          ? undefined
          : selected
            ? `0 0 0 2px ${accentColor}44, 0 8px 24px rgba(0,0,0,0.5)`
            : '0 4px 12px rgba(0,0,0,0.35)',
      }}
      className={`group relative flex flex-col w-[210px] h-[108px] px-3 py-2 rounded-lg border transition-all select-none cursor-grab active:cursor-grabbing ${
        isActive ? 'atax-usage-glow' : ''
      }`}
    >
      {hasUsage && (
        <span
          data-testid="capability-usage-count"
          title={`Used ${usageCount} ${usageCount === 1 ? 'time' : 'times'} in task lifetime`}
          className={`absolute top-1.5 left-2 z-10 inline-flex items-center gap-1 px-1.5 py-0.5 rounded-xs font-mono text-[9px] font-bold tabular-nums border ${
            isActive
              ? 'bg-[#042F2E]/90 border-[#2DD4BF] text-[#99F6E4]'
              : usageCount > 0
                ? 'bg-[var(--atax-theme-canvas)]/85 border-[var(--atax-theme-node-border)] text-[#FDE68A]'
                : 'bg-black/35 border-white/10 text-white/55'
          }`}
        >
          {isActive && (
            <span className="w-1.5 h-1.5 rounded-full bg-[#2DD4BF] atax-activity-pulse" />
          )}
          <span>{usageCount}×</span>
        </span>
      )}

      {isActive && (
        <span className="absolute top-1.5 right-2 z-10 px-1 py-px rounded-xs bg-[#042F2E]/90 border border-[#2DD4BF]/70 font-mono text-[8px] font-bold uppercase tracking-wider text-[#5EEAD4]">
          Live
        </span>
      )}

      {item.onDelete && (
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            item.onDelete?.(item.id);
          }}
          className={`absolute top-1.5 ${isActive ? 'right-11' : 'right-1.5'} z-20 opacity-0 group-hover:opacity-100 p-1 rounded hover:bg-red-500/20 text-white/50 hover:text-red-400 transition-opacity cursor-pointer`}
          aria-label={`Remove ${item.title}`}
          title="Remove"
        >
          <Trash2 size={13} />
        </button>
      )}

      <div className="relative z-10 flex-[2] flex items-center justify-center min-h-0">
        <SpriteIcon
          packId={item.customIconId}
          fallbackRole={isWorkflow ? 'sub_workflow' : 'attached_capability'}
          state={spriteState}
          size={44}
        />
      </div>

      <div className="relative z-10 flex-1 flex items-center justify-center text-center min-h-0 px-1">
        <span
          title={item.title}
          className="font-display w-full text-center"
          style={getNodeTitleWrapStyle(palette.titleColor, titleLayout)}
        >
          {item.title}
        </span>
      </div>

      {/* Source handle connecting to in-cap:capabilities */}
      {!item.hideHandles && (
        <Handle
          type="source"
          position={Position.Right}
          id="out-cap:capabilities"
          title="Capability output (connect to node Capabilities input)"
          style={{ backgroundColor: accentColor }}
          className="!w-3 !h-3 !border-2 !border-[#0A0D12] !-right-1.5 transition-transform hover:!scale-125 cursor-crosshair"
        />
      )}
    </div>
  );
});
