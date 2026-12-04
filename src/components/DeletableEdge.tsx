import React from 'react';
import {
  BaseEdge,
  EdgeLabelRenderer,
  getSmoothStepPath,
  type EdgeProps,
} from '@xyflow/react';
import { Trash2 } from 'lucide-react';

export interface DeletableEdgeData {
  onDeleteEdge?: (edgeId: string) => void;
  [key: string]: unknown;
}

export const DeletableEdge: React.FC<EdgeProps> = ({
  id,
  sourceX,
  sourceY,
  targetX,
  targetY,
  sourcePosition,
  targetPosition,
  style,
  markerEnd,
  selected,
  label,
  labelStyle,
  data,
}) => {
  const [edgePath, labelX, labelY] = getSmoothStepPath({
    sourceX,
    sourceY,
    sourcePosition,
    targetX,
    targetY,
    targetPosition,
  });

  const edgeData = (data ?? {}) as DeletableEdgeData;
  const onDeleteEdge = edgeData.onDeleteEdge;
  const labelText = typeof label === 'string' || typeof label === 'number' ? String(label) : '';

  return (
    <>
      <BaseEdge
        id={id}
        path={edgePath}
        markerEnd={markerEnd}
        style={{
          ...style,
          strokeWidth: selected ? 3 : (style?.strokeWidth ?? 2.2),
        }}
      />
      <EdgeLabelRenderer>
        <div
          style={{
            position: 'absolute',
            transform: `translate(-50%, -50%) translate(${labelX}px, ${labelY}px)`,
            pointerEvents: 'all',
            zIndex: 45,
          }}
          className="nodrag nopan flex items-center gap-1"
        >
          {labelText ? (
            <span
              className="px-1.5 py-0.5 text-[10px] font-medium rounded border shadow-sm select-none"
              style={{
                backgroundColor: 'var(--atax-theme-canvas-panel-strong)',
                borderColor: 'var(--atax-theme-node-border)',
                color: 'var(--atax-theme-node-text)',
                ...(labelStyle as React.CSSProperties | undefined),
              }}
            >
              {labelText}
            </span>
          ) : null}
          {onDeleteEdge ? (
            <button
              type="button"
              onClick={(event) => {
                event.stopPropagation();
                event.preventDefault();
                onDeleteEdge(id);
              }}
              aria-label={`Delete wire${labelText ? ` ${labelText}` : ''}`}
              title="Delete wire"
              className="w-6 h-6 rounded-full border flex items-center justify-center shadow-sm transition-transform hover:scale-110 cursor-pointer"
              style={{
                backgroundColor: 'var(--atax-theme-canvas-panel-strong)',
                borderColor: selected
                  ? 'var(--atax-theme-node-border-selected)'
                  : 'var(--atax-theme-node-border)',
                color: 'var(--atax-theme-node-text)',
              }}
            >
              <Trash2 className="w-3 h-3" />
            </button>
          ) : null}
        </div>
      </EdgeLabelRenderer>
    </>
  );
};
