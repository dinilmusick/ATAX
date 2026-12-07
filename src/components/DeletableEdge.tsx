import React, { useState } from 'react';
import {
  BaseEdge,
  EdgeLabelRenderer,
  getSmoothStepPath,
  type EdgeProps,
} from '@xyflow/react';
import { Activity, Eye, EyeOff, Trash2, X } from 'lucide-react';
import type { WireTraceRecord } from '../types/substrate';
import { Button } from './ui/Button';

export interface DeletableEdgeData {
  onDeleteEdge?: (edgeId: string) => void;
  wireTrace?: WireTraceRecord | null;
  lastPayload?: string | null;
  lastPassedAt?: string | null;
  lastStatus?: 'ok' | 'error' | 'blocked' | null;
  isExecWire?: boolean;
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
  const [inspectOpen, setInspectOpen] = useState(false);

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
  const wireTrace = edgeData.wireTrace ?? null;
  const effectivePayload = wireTrace?.serializedValue ?? edgeData.lastPayload ?? null;
  const effectivePassedAt = wireTrace?.passedAt ?? edgeData.lastPassedAt ?? null;
  const effectiveStatus = wireTrace?.status ?? edgeData.lastStatus ?? null;
  const effectiveError = wireTrace?.error ?? null;
  const isExecWire = Boolean(edgeData.isExecWire);
  const hasTrace = effectivePayload !== null || effectiveStatus !== null || effectiveError !== null;

  const labelText = typeof label === 'string' || typeof label === 'number' ? String(label) : '';

  const resolvedStroke =
    effectiveStatus === 'error' || effectiveStatus === 'blocked'
      ? '#F87171'
      : inspectOpen
        ? '#10B981'
        : isExecWire
          ? '#FACC15'
          : (style?.stroke as string | undefined) || 'var(--atax-theme-edge)';

  const resolvedStrokeWidth = selected || inspectOpen ? 3.2 : isExecWire ? 2.6 : (style?.strokeWidth ?? 2.2);

  return (
    <>
      <BaseEdge
        id={id}
        path={edgePath}
        markerEnd={markerEnd}
        style={{
          ...style,
          stroke: resolvedStroke,
          strokeWidth: resolvedStrokeWidth,
          strokeDasharray:
            effectiveStatus === 'blocked'
              ? '6 4'
              : isExecWire
                ? '8 4'
                : style?.strokeDasharray,
          filter:
            inspectOpen
              ? 'drop-shadow(0 0 6px #10B981)'
              : effectiveStatus === 'error' || effectiveStatus === 'blocked'
                ? 'drop-shadow(0 0 6px rgba(248, 113, 113, 0.7))'
                : isExecWire
                  ? 'drop-shadow(0 0 4px rgba(250, 204, 21, 0.45))'
                  : undefined,
        }}
      />
      <EdgeLabelRenderer>
        <div
          style={{
            position: 'absolute',
            transform: `translate(-50%, -50%) translate(${labelX}px, ${labelY}px)`,
            pointerEvents: 'all',
            zIndex: inspectOpen ? 65 : 45,
          }}
          className="nodrag nopan flex flex-col items-center gap-1"
        >
          <div className="flex items-center gap-1">
            {labelText ? (
              <span
                className="px-1.5 py-0.5 text-[10px] font-medium rounded border shadow-sm select-none"
                style={{
                  backgroundColor: 'var(--atax-theme-canvas-panel-strong)',
                  borderColor:
                    effectiveStatus === 'error' || effectiveStatus === 'blocked'
                      ? '#F87171'
                      : isExecWire
                        ? '#FACC15'
                        : 'var(--atax-theme-node-border)',
                  color: isExecWire ? '#FDE047' : 'var(--atax-theme-node-text)',
                  ...(labelStyle as React.CSSProperties | undefined),
                }}
              >
                {isExecWire ? `⚡ ${labelText}` : labelText}
              </span>
            ) : null}

            <Button
              variant="secondary"
              size="iconXs"
              themeSurface={false}
              data-testid={`wire-inspect-btn-${id}`}
              onClick={(event) => {
                event.stopPropagation();
                event.preventDefault();
                setInspectOpen((prev) => !prev);
              }}
              aria-label={inspectOpen ? 'Hide wire data inspector' : 'Inspect last passed wire data'}
              title={
                hasTrace
                  ? 'Inspect last passed data on this wire'
                  : 'Wire data inspector (run workflow to capture data)'
              }
              className="rounded-full shadow-sm transition-transform hover:scale-110"
              style={{
                backgroundColor: inspectOpen
                  ? '#059669'
                  : effectiveStatus === 'error' || effectiveStatus === 'blocked'
                    ? '#7F1D1D'
                    : hasTrace
                      ? '#0F2428'
                      : 'var(--atax-theme-canvas-panel-strong)',
                borderColor: inspectOpen
                  ? '#34D399'
                  : effectiveStatus === 'error' || effectiveStatus === 'blocked'
                    ? '#F87171'
                    : hasTrace
                      ? '#10B981'
                      : 'var(--atax-theme-node-border)',
                color: inspectOpen || hasTrace ? '#ECFDF5' : 'var(--atax-theme-node-text)',
              }}
            >
              {inspectOpen ? <EyeOff className="w-3 h-3" /> : <Eye className="w-3 h-3" />}
            </Button>

            {onDeleteEdge ? (
              <Button
                variant="secondary"
                size="iconXs"
                themeSurface={false}
                onClick={(event) => {
                  event.stopPropagation();
                  event.preventDefault();
                  onDeleteEdge(id);
                }}
                aria-label={`Delete wire${labelText ? ` ${labelText}` : ''}`}
                title="Delete wire"
                className="rounded-full shadow-sm transition-transform hover:scale-110"
                style={{
                  backgroundColor: 'var(--atax-theme-canvas-panel-strong)',
                  borderColor: selected
                    ? 'var(--atax-theme-node-border-selected)'
                    : 'var(--atax-theme-node-border)',
                  color: 'var(--atax-theme-node-text)',
                }}
              >
                <Trash2 className="w-3 h-3" />
              </Button>
            ) : null}
          </div>

          {inspectOpen && (
            <div
              data-testid={`wire-inspector-popover-${id}`}
              onClick={(e) => e.stopPropagation()}
              className="w-64 rounded-sm border border-[#10B981]/60 bg-[#0A0E12]/95 text-[#E2E8F0] shadow-2xl p-2.5 space-y-1.5 font-mono text-[10px] backdrop-blur-md"
            >
              <div className="flex items-center justify-between gap-2 border-b border-white/10 pb-1.5">
                <div className="flex items-center gap-1.5 min-w-0">
                  <Activity className="w-3 h-3 text-[#34D399] shrink-0" />
                  <span className="uppercase tracking-wider font-bold text-[#94A3B8] truncate">
                    Wire Data
                  </span>
                  {effectiveStatus && (
                    <span
                      className={`px-1 py-px rounded-xs text-[8px] font-bold uppercase ${
                        effectiveStatus === 'ok'
                          ? 'bg-[#064E3B] text-[#6EE7B7]'
                          : 'bg-[#7F1D1D] text-[#FECACA]'
                      }`}
                    >
                      {effectiveStatus}
                    </span>
                  )}
                </div>
                <button
                  type="button"
                  aria-label="Close wire inspector"
                  onClick={(e) => {
                    e.stopPropagation();
                    setInspectOpen(false);
                  }}
                  className="text-[#94A3B8] hover:text-white"
                >
                  <X className="w-3 h-3" />
                </button>
              </div>

              {wireTrace?.valueType && (
                <div className="flex items-center justify-between text-[9px] text-[#94A3B8]">
                  <span>Type: {wireTrace.valueType}</span>
                  {effectivePassedAt && (
                    <span>
                      {new Date(effectivePassedAt).toLocaleTimeString([], {
                        hour: '2-digit',
                        minute: '2-digit',
                        second: '2-digit',
                      })}
                    </span>
                  )}
                </div>
              )}

              {effectiveError ? (
                <div className="p-1.5 rounded-xs bg-[#2A0E0E] border border-[#F87171]/40 text-[#FCA5A5] break-words">
                  {effectiveError}
                </div>
              ) : effectivePayload !== null ? (
                <pre className="p-2 rounded-xs bg-black/60 border border-white/10 text-[#6EE7B7] max-h-36 overflow-auto whitespace-pre-wrap break-all select-text">
                  {effectivePayload}
                </pre>
              ) : (
                <div className="p-2 rounded-xs bg-black/40 border border-white/5 text-[#64748B] italic text-center">
                  No data passed yet. Run the task workflow to capture wire payloads.
                </div>
              )}
            </div>
          )}
        </div>
      </EdgeLabelRenderer>
    </>
  );
};
