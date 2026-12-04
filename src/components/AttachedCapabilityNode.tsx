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
      className={`group relative w-[210px] h-[108px] rounded-lg border transition-all select-none cursor-grab active:cursor-grabbing ${
        isActive ? 'atax-usage-glow' : ''
      }`}
    >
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

      {item.onDelete && (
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

      {/* Source handle connecting to in-cap:capabilities */}
      {!item.hideHandles && (
        <Handle
          type="source"
          position={Position.Right}
          id="out-cap:capabilities"
          title="Capability output (connect to node Capabilities input)"
          style={{
            backgroundColor: handleColor,
            borderColor: 'var(--atax-theme-handle-border)',
          }}
          className="!w-3.5 !h-3.5 !border-2 !rounded-full !-right-1.5 transition-transform hover:!scale-125 cursor-crosshair"
        />
      )}
    </div>
  );
});
