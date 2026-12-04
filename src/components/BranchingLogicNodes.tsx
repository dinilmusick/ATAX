import React from 'react';
import { Handle, Position, type NodeProps } from '@xyflow/react';
import type { BranchingNodeItem } from '../types/substrate';
import { defaultPortLabelsForBranching } from '../utils/graphAnnotations';
import { computeNodeTitleLayout, getNodeTitleWrapStyle } from '../utils/nodeTypography';
import type { IconSemanticState } from '../utils/spriteIcons';
import { SpriteIcon } from './SpriteIcon';
import { useATAXTheme } from '../theme/ATAXTheme';
import { HANDLE_ROLE_COLORS } from '../utils/handleColors';

export const BRANCHING_NODE_SIZE = { width: 256, height: 144 };

export type EnrichedBranchingNodeData = BranchingNodeItem & {
  customBodyColor?: string;
  customIconId?: string;
  spriteState?: IconSemanticState;
  hideHandles?: boolean;
};

function getPortTopPercent(index: number, total: number): number {
  return Math.round(((index + 1) / (total + 1)) * 100);
}

/**
 * MULTI-IN / SINGLE-OUT SELECTOR — Converging Funnel Multiplexer (256 x 144)
 */
export const MultiInSingleOutNode = React.memo(function MultiInSingleOutNode({
  data,
  selected,
}: NodeProps) {
  const { theme } = useATAXTheme();
  const node = data as unknown as EnrichedBranchingNodeData;
  const titleColor = theme.tokens.nodeText;
  const handleColor = HANDLE_ROLE_COLORS.branchMiso;
  const selectedRing = selected ? 'var(--atax-theme-node-border-selected)' : handleColor;
  const count = Math.min(4, Math.max(2, node.portCount || 3));
  const labels =
    node.portLabels && node.portLabels.length >= count
      ? node.portLabels.slice(0, count)
      : defaultPortLabelsForBranching('multi_in_single_out', count);

  return (
    <div
      data-node-id={node.id}
      data-node-shape="branch-miso-funnel"
      style={selected ? { boxShadow: `0 0 0 2.5px ${selectedRing}` } : undefined}
      className="group relative w-full h-full cursor-grab active:cursor-grabbing select-none"
    >

      {!node.hideHandles && labels.map((label, idx) => {
        const top = getPortTopPercent(idx, count);
        return (
          <React.Fragment key={`in-${idx}`}>
            <Handle
              id={`in-${idx}`}
              type="target"
              position={Position.Left}
              style={{
                top: `${top}%`,
                backgroundColor: handleColor,
                borderColor: 'var(--atax-theme-handle-border)',
              }}
              className="!w-3.5 !h-3.5 !border-2 !rounded-full"
            />
            <span
              className="pointer-events-none absolute left-3 -translate-y-1/2 font-mono text-[9px] font-semibold uppercase tracking-tight"
              style={{ top: `${top}%`, color: handleColor }}
            >
              {label}
            </span>
          </React.Fragment>
        );
      })}

      {(() => {
        const titleLayout = computeNodeTitleLayout({
          title: node.title,
          widthPx: Math.round((BRANCHING_NODE_SIZE.width - 76) * 0.52),
          heightPx: BRANCHING_NODE_SIZE.height - 20,
          compact: true,
        });
        return (
          <div className="relative z-10 w-full h-full flex flex-row items-center pl-14 pr-5 py-2.5">
            <div className="w-[64%] h-full flex items-center justify-center shrink-0 overflow-hidden">
              <SpriteIcon
                packId={node.customIconId}
                fallbackRole="multi_in_single_out"
                state={node.spriteState || 'idle'}
                size={88}
              />
            </div>
            <div className="w-[64%] h-full flex items-center justify-center min-w-0 overflow-hidden pl-1.5">
              <h3
                className="font-display w-full text-center"
                style={getNodeTitleWrapStyle(titleColor, titleLayout)}
                title={node.title}
              >
                {node.title}
              </h3>
            </div>
          </div>
        );
      })()}

      {!node.hideHandles && (
        <Handle
          id="out-0"
          type="source"
          position={Position.Right}
          style={{ backgroundColor: handleColor, borderColor: 'var(--atax-theme-handle-border)' }}
          className="!w-3.5 !h-3.5 !border-2 !rounded-full"
        />
      )}
    </div>
  );
});

/**
 * SINGLE-IN / MULTI-OUT SELECTOR — Diverging Prism Router (256 x 144)
 */
export const SingleInMultiOutNode = React.memo(function SingleInMultiOutNode({
  data,
  selected,
}: NodeProps) {
  const { theme } = useATAXTheme();
  const node = data as unknown as EnrichedBranchingNodeData;
  const titleColor = theme.tokens.nodeText;
  const handleColor = HANDLE_ROLE_COLORS.branchSimo;
  const selectedRing = selected ? 'var(--atax-theme-node-border-selected)' : handleColor;
  const count = Math.min(4, Math.max(2, node.portCount || 3));
  const labels =
    node.portLabels && node.portLabels.length >= count
      ? node.portLabels.slice(0, count)
      : defaultPortLabelsForBranching('single_in_multi_out', count);

  return (
    <div
      data-node-id={node.id}
      data-node-shape="branch-simo-prism"
      style={selected ? { boxShadow: `0 0 0 2.5px ${selectedRing}` } : undefined}
      className="group relative w-full h-full cursor-grab active:cursor-grabbing select-none"
    >

      {!node.hideHandles && (
        <Handle
          id="in-0"
          type="target"
          position={Position.Left}
          style={{ backgroundColor: handleColor, borderColor: 'var(--atax-theme-handle-border)' }}
          className="!w-3.5 !h-3.5 !border-2 !rounded-full"
        />
      )}

      {(() => {
        const titleLayout = computeNodeTitleLayout({
          title: node.title,
          widthPx: Math.round((BRANCHING_NODE_SIZE.width - 80) * 0.52),
          heightPx: BRANCHING_NODE_SIZE.height - 20,
          compact: true,
        });
        return (
          <div className="relative z-10 w-full h-full flex flex-row items-center pl-5 pr-15 py-2.5">
            <div className="w-[64%] h-full flex items-center justify-center shrink-0 overflow-hidden">
              <SpriteIcon
                packId={node.customIconId}
                fallbackRole="single_in_multi_out"
                state={node.spriteState || 'idle'}
                size={88}
              />
            </div>
            <div className="w-[64%] h-full flex items-center justify-center min-w-0 overflow-hidden pl-1.5">
              <h3
                className="font-display w-full text-center"
                style={getNodeTitleWrapStyle(titleColor, titleLayout)}
                title={node.title}
              >
                {node.title}
              </h3>
            </div>
          </div>
        );
      })()}

      {!node.hideHandles && labels.map((label, idx) => {
        const top = getPortTopPercent(idx, count);
        return (
          <React.Fragment key={`out-${idx}`}>
            <span
              className="pointer-events-none absolute right-3 -translate-y-1/2 font-mono text-[9px] font-semibold uppercase tracking-tight text-right max-w-[56px] truncate"
              style={{ top: `${top}%`, color: handleColor }}
            >
              {label}
            </span>
            <Handle
              id={`out-${idx}`}
              type="source"
              position={Position.Right}
              style={{
                top: `${top}%`,
                backgroundColor: handleColor,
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
 * FAN-OUT NODE — Parallel Broadcast Manifold (256 x 144)
 */
export const FanOutNode = React.memo(function FanOutNode({ data, selected }: NodeProps) {
  const { theme } = useATAXTheme();
  const node = data as unknown as EnrichedBranchingNodeData;
  const titleColor = theme.tokens.nodeText;
  const handleColor = HANDLE_ROLE_COLORS.branchFanOut;
  const selectedRing = selected ? 'var(--atax-theme-node-border-selected)' : handleColor;
  const count = Math.min(4, Math.max(2, node.portCount || 3));
  const labels =
    node.portLabels && node.portLabels.length >= count
      ? node.portLabels.slice(0, count)
      : defaultPortLabelsForBranching('fan_out', count);

  return (
    <div
      data-node-id={node.id}
      data-node-shape="branch-fan-out"
      style={selected ? { boxShadow: `0 0 0 2.5px ${selectedRing}` } : undefined}
      className="group relative w-full h-full cursor-grab active:cursor-grabbing select-none"
    >

      {!node.hideHandles && (
        <Handle
          id="in-0"
          type="target"
          position={Position.Left}
          style={{ backgroundColor: handleColor, borderColor: 'var(--atax-theme-handle-border)' }}
          className="!w-3.5 !h-3.5 !border-2 !rounded-full"
        />
      )}

      {(() => {
        const titleLayout = computeNodeTitleLayout({
          title: node.title,
          widthPx: Math.round((BRANCHING_NODE_SIZE.width - 80) * 0.52),
          heightPx: BRANCHING_NODE_SIZE.height - 20,
          compact: true,
        });
        return (
          <div className="relative z-10 w-full h-full flex flex-row items-center pl-5 pr-15 py-2.5">
            <div className="w-[64%] h-full flex items-center justify-center shrink-0 overflow-hidden">
              <SpriteIcon
                packId={node.customIconId}
                fallbackRole="fan_out"
                state={node.spriteState || 'idle'}
                size={88}
              />
            </div>
            <div className="w-[64%] h-full flex items-center justify-center min-w-0 overflow-hidden pl-1.5">
              <h3
                className="font-display w-full text-center"
                style={getNodeTitleWrapStyle(titleColor, titleLayout)}
                title={node.title}
              >
                {node.title}
              </h3>
            </div>
          </div>
        );
      })()}

      {!node.hideHandles && labels.map((label, idx) => {
        const top = getPortTopPercent(idx, count);
        return (
          <React.Fragment key={`fan-${idx}`}>
            <span
              className="pointer-events-none absolute right-3 -translate-y-1/2 font-mono text-[9px] font-semibold uppercase tracking-tight text-right max-w-[56px] truncate"
              style={{ top: `${top}%`, color: handleColor }}
            >
              {label}
            </span>
            <Handle
              id={`out-${idx}`}
              type="source"
              position={Position.Right}
              style={{
                top: `${top}%`,
                backgroundColor: handleColor,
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
