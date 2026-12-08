import React, { useMemo } from 'react';
import { Handle, Position, type NodeProps } from '@xyflow/react';
import { Play, Trash2 } from 'lucide-react';
import type { ScriptNodeItem } from '../types/substrate';
import { MAX_SCRIPT_LINES, validateScriptConstraints } from '../utils/scriptEngine';
import { resolveNodeSpriteState } from '../utils/spriteIcons';
import { SpriteIcon } from './SpriteIcon';
import { useATAXTheme } from '../theme/ATAXTheme';
import { getContrastTextPalette } from '../utils/deadlineHighlight';
import { HANDLE_ROLE_COLORS } from '../utils/handleColors';
import { Button } from './ui/Button';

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
  const fill = theme.tokens.nodeScript;
  const palette = {
    ...getContrastTextPalette(fill),
    titleColor: theme.tokens.nodeText,
  };
  const constraint = useMemo(() => validateScriptConstraints(item.code || ''), [item.code]);
  const liveConstraintError = !constraint.valid ? constraint.error : null;
  const displayError = liveConstraintError || item.lastError;
  const hasError = Boolean(displayError);
  const runCount = item.runCount ?? 0;
  const accent = hasError ? HANDLE_ROLE_COLORS.evalFail : HANDLE_ROLE_COLORS.scriptOut;
  const lineTone =
    constraint.lineCount > MAX_SCRIPT_LINES
      ? 'text-[#F87171] border-[#F87171]/60'
      : constraint.lineCount >= Math.floor(MAX_SCRIPT_LINES * 0.9)
        ? 'text-[#F59E0B] border-[#F59E0B]/50'
        : 'text-[var(--atax-theme-text-muted)] border-[var(--atax-theme-node-border)]';

  return (
    <div
      data-node-id={item.id}
      data-node-shape="script-node"
      data-testid={`script-node-${item.id}`}
      data-run-count={runCount}
      data-line-count={constraint.lineCount}
      style={{
        backgroundColor: fill,
        borderColor: selected ? 'var(--atax-theme-node-border-selected)' : accent,
        boxShadow: selected
          ? '0 0 0 2px var(--atax-theme-node-border-selected), 0 10px 26px rgba(0,0,0,0.35)'
          : '0 6px 16px rgba(0,0,0,0.22)',
      }}
      className="group relative w-full h-full rounded-sm border-2 flex flex-col overflow-hidden select-none"
    >
      {!item.hideHandles && (
        <>
          <Handle
            id="exec-in"
            type="target"
            position={Position.Left}
            title="Execution Input (⚡)"
            style={{
              top: '22%',
              backgroundColor: HANDLE_ROLE_COLORS.execPin,
              borderColor: 'var(--atax-theme-handle-border)',
            }}
            className="!w-3.5 !h-3.5 !border-2 !rounded-xs"
          />
          <Handle
            id={`in-script:${item.inputType || 'any'}`}
            type="target"
            position={Position.Left}
            title={`Typed Data Input (${item.inputType || 'any'})`}
            style={{
              top: '52%',
              backgroundColor: HANDLE_ROLE_COLORS.scriptIn,
              borderColor: 'var(--atax-theme-handle-border)',
            }}
            className="!w-3.5 !h-3.5 !border-2 !rounded-full"
          />
          <Handle
            id="in-cap:capabilities"
            type="target"
            position={Position.Left}
            title="Capability / Capability Workflow Input (Code-Mode bindings)"
            style={{
              top: '80%',
              backgroundColor: HANDLE_ROLE_COLORS.capabilities,
              borderColor: 'var(--atax-theme-handle-border)',
            }}
            className="!w-3.5 !h-3.5 !border-2 !rounded-sm"
          />
          <Handle
            id="exec-out"
            type="source"
            position={Position.Right}
            title="Execution Output (⚡)"
            style={{
              top: '28%',
              backgroundColor: HANDLE_ROLE_COLORS.execPin,
              borderColor: 'var(--atax-theme-handle-border)',
            }}
            className="!w-3.5 !h-3.5 !border-2 !rounded-xs"
          />
          <Handle
            id={`out-script:${item.outputType || 'any'}`}
            type="source"
            position={Position.Right}
            title={`Typed Return Value Output (${item.outputType || 'any'})`}
            style={{
              top: '62%',
              backgroundColor: HANDLE_ROLE_COLORS.scriptOut,
              borderColor: 'var(--atax-theme-handle-border)',
            }}
            className="!w-3.5 !h-3.5 !border-2 !rounded-full"
          />
        </>
      )}

      {/* Header (Drag Handle) */}
      <div
        className="px-2.5 py-1.5 border-b flex items-center justify-between gap-1.5 cursor-grab active:cursor-grabbing"
        style={{ borderColor: palette.dividerColor, backgroundColor: palette.trackBg }}
      >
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
            style={{ color: palette.titleColor }}
            className="nodrag nowheel w-full bg-transparent font-mono text-[11px] font-semibold focus:outline-none focus:underline"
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
            style={
              runCount > 0
                ? undefined
                : {
                    backgroundColor: palette.trackBg,
                    borderColor: palette.dividerColor,
                    color: palette.mutedColor,
                  }
            }
            className={`px-1.5 py-0.5 rounded-xs font-mono text-[9px] font-bold tabular-nums border ${
              runCount > 0 ? 'bg-[#064E3B]/85 border-[#34D399]/60 text-[#A7F3D0]' : ''
            }`}
          >
            {runCount}×
          </span>

          <Button
            variant="success"
            size="xs"
            data-testid={`script-run-btn-${item.id}`}
            aria-label={`Run ${item.title}`}
            onClick={() => item.onRunScript?.(item.id)}
            className="px-2 uppercase"
          >
            <Play className="w-2.5 h-2.5 fill-current" />
            Run
          </Button>

          {item.onDelete && (
            <Button
              variant="ghost"
              size="icon2xs"
              aria-label={`Delete script node ${item.title}`}
              onClick={() => item.onDelete?.(item.id)}
              style={{ color: palette.mutedColor }}
              className="hover:text-red-500 hover:bg-transparent"
              title="Delete script node"
            >
              <Trash2 className="w-3.5 h-3.5" />
            </Button>
          )}
        </div>
      </div>

      {/* Monospace JS Editor */}
      <textarea
        aria-label="JavaScript snippet"
        spellCheck={false}
        value={item.code}
        onChange={(e) => item.onUpdateCode?.(item.id, e.target.value)}
        placeholder="// Code-Mode JS (<= 200L, no imports): await capabilities[slug].call(endpoint, args) / workflows[slug](args)"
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

