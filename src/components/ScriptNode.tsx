import React, { useMemo } from 'react';
import { Handle, Position, type NodeProps } from '@xyflow/react';
import { Play, Trash2 } from 'lucide-react';
import type { ScriptNodeItem } from '../types/substrate';
import { DEFAULT_NODE_BODY_COLORS } from '../utils/graphAnnotations';
import { MAX_SCRIPT_LINES, validateScriptConstraints } from '../utils/scriptEngine';
import { resolveNodeSpriteState } from '../utils/spriteIcons';
import { SpriteIcon } from './SpriteIcon';
import { resolveThemedNodeColor, useATAXTheme } from '../theme/ATAXTheme';

export const SCRIPT_NODE_SIZE = { width: 320, height: 256 };

export type EnrichedScriptNodeData = ScriptNodeItem & {
  customBodyColor?: string;
  customIconId?: string;
  isRunning?: boolean;
  hideHandles?: boolean;
  onUpdateTitle?: (id: string, title: string) => void;
  onUpdateCode?: (id: string, code: string) => void;
  onRunScript?: (id: string) => void;
  onDelete?: (id: string) => void;
};

export const ScriptNode = React.memo(function ScriptNode({
  data,
  selected,
}: NodeProps) {
  const { theme } = useATAXTheme();
  const item = data as unknown as EnrichedScriptNodeData;
  const fill = resolveThemedNodeColor(
    item.customBodyColor,
    DEFAULT_NODE_BODY_COLORS.script_node,
    theme.tokens.nodeScript
  );
  const constraint = useMemo(() => validateScriptConstraints(item.code || ''), [item.code]);
  const liveConstraintError = !constraint.valid ? constraint.error : null;
  const displayError = liveConstraintError || item.lastError;
  const hasError = Boolean(displayError);
  const runCount = item.runCount ?? 0;
  const accent = hasError ? '#F87171' : '#34D399';
  const lineTone =
    constraint.lineCount > MAX_SCRIPT_LINES
      ? 'text-[#FCA5A5] border-[#F87171]/60 bg-[#3B1111]/80'
      : constraint.lineCount >= Math.floor(MAX_SCRIPT_LINES * 0.9)
        ? 'text-[#FDE68A] border-[#F59E0B]/50 bg-[#2E1E08]/75'
        : 'text-[#94A3B8] border-white/15 bg-black/35';

  return (
    <div
      data-node-id={item.id}
      data-node-shape="script-node"
      data-testid={`script-node-${item.id}`}
      data-run-count={runCount}
      data-line-count={constraint.lineCount}
      style={{
        backgroundColor: fill,
        borderColor: selected ? '#F7F3EC' : accent,
        boxShadow: selected
          ? `0 0 0 2px ${accent}44, 0 10px 26px rgba(0,0,0,0.55)`
          : '0 6px 16px rgba(0,0,0,0.4)',
      }}
      className="group relative w-full h-full rounded-sm border-2 flex flex-col overflow-hidden select-none"
    >
      {!item.hideHandles && (
        <>
          <Handle
            id="in-script:any"
            type="target"
            position={Position.Left}
            style={{ top: '50%', backgroundColor: '#34D399', borderColor: fill }}
            className="!w-3 !h-3 !border-2 !rounded-full"
          />
          <Handle
            id="out-script:any"
            type="source"
            position={Position.Right}
            style={{ top: '50%', backgroundColor: '#34D399', borderColor: fill }}
            className="!w-3 !h-3 !border-2 !rounded-full"
          />
        </>
      )}

      {/* Header (Drag Handle) */}
      <div className="px-2.5 py-1.5 border-b border-white/15 bg-black/25 flex items-center justify-between gap-1.5 cursor-grab active:cursor-grabbing">
        <div className="flex items-center gap-1.5 min-w-0 flex-1">
          <SpriteIcon
            packId={item.customIconId}
            fallbackRole="script_node"
            state={resolveNodeSpriteState({
              hasError,
              isActive: Boolean(item.isRunning),
              status: hasError
                ? 'failed'
                : runCount > 0
                  ? 'completed'
                  : 'idle',
            })}
            size={20}
          />
          <input
            type="text"
            aria-label="Script node title"
            value={item.title}
            onChange={(e) => item.onUpdateTitle?.(item.id, e.target.value)}
            className="nodrag nowheel w-full bg-transparent font-mono text-[11px] font-semibold text-[#F7F3EC] focus:outline-none focus:underline"
          />
        </div>

        <div className="nodrag flex items-center gap-1 shrink-0">
          <span
            data-testid={`script-line-count-${item.id}`}
            title={`Lines used: ${constraint.lineCount} of ${MAX_SCRIPT_LINES} maximum`}
            className={`px-1.5 py-0.5 rounded-xs font-mono text-[9px] font-semibold tabular-nums border ${lineTone}`}
          >
            {constraint.lineCount}/{MAX_SCRIPT_LINES}
          </span>

          <span
            data-testid="script-run-count"
            title={`Executed ${runCount} ${runCount === 1 ? 'time' : 'times'}`}
            className={`px-1.5 py-0.5 rounded-xs font-mono text-[9px] font-bold tabular-nums border ${
              runCount > 0
                ? 'bg-[#064E3B]/80 border-[#34D399]/60 text-[#A7F3D0]'
                : 'bg-black/35 border-white/15 text-[#94A3B8]'
            }`}
          >
            {runCount}×
          </span>

          <button
            type="button"
            data-testid={`script-run-btn-${item.id}`}
            aria-label={`Run ${item.title}`}
            onClick={() => item.onRunScript?.(item.id)}
            className="inline-flex items-center gap-1 px-2 py-0.5 rounded-xs bg-[#059669] hover:bg-[#10B981] text-[#051B14] font-mono text-[10px] font-bold uppercase cursor-pointer"
          >
            <Play className="w-2.5 h-2.5 fill-current" />
            Run
          </button>

          {item.onDelete && (
            <button
              type="button"
              aria-label={`Delete script node ${item.title}`}
              onClick={() => item.onDelete?.(item.id)}
              className="p-0.5 text-white/50 hover:text-red-400 cursor-pointer"
              title="Delete script node"
            >
              <Trash2 className="w-3.5 h-3.5" />
            </button>
          )}
        </div>
      </div>

      {/* Monospace JS Editor */}
      <textarea
        aria-label="JavaScript snippet"
        spellCheck={false}
        value={item.code}
        onChange={(e) => item.onUpdateCode?.(item.id, e.target.value)}
        placeholder="// Standalone JS (<= 200 lines, no imports)..."
        className="nodrag nowheel flex-1 w-full resize-none bg-[#090F0D] px-2.5 py-2 font-mono text-[11px] leading-relaxed text-[#E2F5EC] placeholder:text-[#5F786D] focus:outline-none"
      />

      {/* Output Console Footer */}
      <div
        data-testid={`script-output-${item.id}`}
        className={`nodrag nowheel max-h-[84px] overflow-y-auto px-2.5 py-1.5 border-t font-mono text-[10px] space-y-0.5 ${
          hasError
            ? 'bg-[#2A0E0E] border-[#F87171]/40 text-[#FCA5A5]'
            : 'bg-black/45 border-white/10 text-[#CBD5E1]'
        }`}
      >
        <div className="flex items-center justify-between gap-2 text-[9px] uppercase tracking-wider opacity-80">
          <span>
            {hasError ? 'Constraint / Error' : 'Inbuilt JS'} · No imports · ≤{MAX_SCRIPT_LINES}L
          </span>
          {typeof item.lastDurationMs === 'number' && !liveConstraintError && (
            <span className="tabular-nums">{item.lastDurationMs} ms</span>
          )}
        </div>
        {item.lastLogs && item.lastLogs.length > 0 && !liveConstraintError && (
          <div className="text-[#94A3B8] space-y-0.5">
            {item.lastLogs.slice(-3).map((line, i) => (
              <div key={i} className="truncate">
                › {line}
              </div>
            ))}
          </div>
        )}
        <div
          className={`text-[10px] leading-snug font-semibold ${
            hasError ? 'text-[#FECACA] break-words' : 'text-[#6EE7B7] truncate'
          }`}
        >
          {hasError
            ? displayError
            : item.lastOutput !== null && item.lastOutput !== undefined
              ? `= ${item.lastOutput}`
              : 'Press Run to execute in inbuilt JS sandbox'}
        </div>
      </div>
    </div>
  );
});

