import React from 'react';
import { Handle, Position, type NodeProps } from '@xyflow/react';
import { GitMerge, Split } from 'lucide-react';
import type { EvalNodeItem, FieldBreakNodeItem, ObjectVariableItem } from '../types/substrate';
import { evaluateEvalNode } from '../utils/executionProjection';
import { buildFieldHandleId } from '../utils/graphFields';
import { getContrastTextPalette } from '../utils/deadlineHighlight';
import { computeNodeTitleLayout, getNodeTitleWrapStyle } from '../utils/nodeTypography';
import { resolveNodeSpriteState } from '../utils/spriteIcons';
import { SpriteIcon } from './SpriteIcon';
import { useATAXTheme } from '../theme/ATAXTheme';
import { getHandleColor, HANDLE_ROLE_COLORS } from '../utils/handleColors';

export const OBJECT_VARIABLE_NODE_SIZE = { width: 244, height: 126 };
export const EVAL_NODE_SIZE = { width: 268, height: 146 };
export const FIELD_BREAK_NODE_WIDTH = 280;

export function getFieldBreakNodeSize(fieldsCount: number): { width: number; height: number } {
  const count = Math.max(1, fieldsCount);
  return {
    width: FIELD_BREAK_NODE_WIDTH,
    height: 82 + count * 34,
  };
}

export type EnrichedObjectVariableNodeData = ObjectVariableItem & {
  customBodyColor?: string;
  customIconId?: string;
  hideHandles?: boolean;
  upstreamPreviewValue?: string | null;
  onUpdateValue?: (id: string, value: string) => void;
};

export const ObjectVariableNode = React.memo(function ObjectVariableNode({
  data,
  selected,
}: NodeProps) {
  const { theme } = useATAXTheme();
  const variable = data as unknown as EnrichedObjectVariableNodeData;
  const op = variable.operation || 'both';
  const showSet = op === 'set' || op === 'both';
  const showGet = op === 'get' || op === 'both';
  const palette = {
    ...getContrastTextPalette(theme.tokens.nodeObject),
    titleColor: theme.tokens.nodeText,
  };
  const setColor = HANDLE_ROLE_COLORS.variableSet;
  const getColor = HANDLE_ROLE_COLORS.variableGet;
  const hasUsage = typeof variable.usageCount === 'number';
  const usageCount = variable.usageCount ?? 0;
  const titleLayout = computeNodeTitleLayout({
    title: variable.name,
    widthPx: Math.round((OBJECT_VARIABLE_NODE_SIZE.width - 72) * 0.52),
    heightPx: OBJECT_VARIABLE_NODE_SIZE.height - 20,
    compact: true,
  });

  return (
    <div
      data-node-id={variable.id}
      data-node-shape="object-variable"
      data-var-operation={op}
      data-port-binding={variable.portBinding || undefined}
      data-active-usage={variable.isActiveUsage ? 'true' : 'false'}
      data-usage-count={hasUsage ? usageCount : undefined}
      className={`relative w-full h-full rounded-sm select-none cursor-grab active:cursor-grabbing ${
        variable.isActiveUsage ? 'atax-usage-glow' : ''
      }`}
      style={{
        boxShadow: variable.isActiveUsage
          ? undefined
          : selected
            ? '0 0 0 2.5px var(--atax-theme-node-border-selected)'
            : undefined,
      }}
    >
      {hasUsage && (
        <span
          data-testid="variable-usage-count"
          title={`Used ${usageCount} ${usageCount === 1 ? 'time' : 'times'} in task lifetime`}
          style={{
            backgroundColor: palette.trackBg,
            borderColor: variable.isActiveUsage ? HANDLE_ROLE_COLORS.evalPass : palette.dividerColor,
            color: usageCount > 0 || variable.isActiveUsage ? palette.titleColor : palette.mutedColor,
          }}
          className="absolute top-1.5 right-2 z-20 px-1.5 py-0.5 rounded-xs font-mono text-[9px] font-bold tabular-nums border"
        >
          {usageCount}×
        </span>
      )}
      {showSet && !variable.hideHandles && (
        <>
          <Handle
            id={`set:${variable.valueType}`}
            type="target"
            position={Position.Left}
            style={{
              top: '50%',
              backgroundColor: setColor,
              borderColor: 'var(--atax-theme-handle-border)',
            }}
            className="!w-3.5 !h-3.5 !border-2 !rounded-full"
          />
          <span
            className="pointer-events-none absolute left-2 -translate-y-1/2 font-mono text-[8px] font-bold uppercase"
            style={{ top: '50%', color: setColor }}
          >
            Set
          </span>
        </>
      )}

      <div className="relative z-10 w-full h-full flex flex-row items-center px-9 py-2.5">
        <div className="w-[64%] h-full flex items-center justify-center shrink-0 overflow-hidden">
          <SpriteIcon
            packId={variable.customIconId}
            fallbackRole="object_variable"
            state={resolveNodeSpriteState({
              isActive: Boolean(variable.isActiveUsage),
              status: variable.isActiveUsage ? 'active' : 'idle',
            })}
            size={80}
          />
        </div>
        <div className="w-[64%] h-full flex items-center justify-center min-w-0 overflow-hidden pl-1.5">
          <span
            title={variable.name}
            className="font-display w-full text-center"
            style={getNodeTitleWrapStyle(palette.titleColor, titleLayout)}
          >
            {variable.name}
          </span>
        </div>
      </div>

      {showGet && !variable.hideHandles && (
        <>
          <span
            className="pointer-events-none absolute right-2 -translate-y-1/2 font-mono text-[8px] font-bold uppercase"
            style={{ top: '50%', color: getColor }}
          >
            Get
          </span>
          <Handle
            id={`get:${variable.valueType}`}
            type="source"
            position={Position.Right}
            style={{
              top: '50%',
              backgroundColor: getColor,
              borderColor: 'var(--atax-theme-handle-border)',
            }}
            className="!w-3.5 !h-3.5 !border-2 !rounded-full"
          />
        </>
      )}
    </div>
  );
});

export type EnrichedFieldBreakNodeData = FieldBreakNodeItem & {
  customBodyColor?: string;
  hideHandles?: boolean;
  upstreamWholeValue?: string | null;
  extractedValues?: Record<string, string | undefined>;
  assembledValue?: string | null;
  fieldValues?: Record<string, string | undefined>;
};

export const FieldBreakFlowNode = React.memo(function FieldBreakFlowNode({
  data,
  selected,
}: NodeProps) {
  const { theme } = useATAXTheme();
  const node = data as unknown as EnrichedFieldBreakNodeData;
  const palette = {
    ...getContrastTextPalette(theme.tokens.nodeObject),
    titleColor: theme.tokens.nodeText,
  };
  const isBreakOut = node.direction === 'break_output';
  const wholeColor = isBreakOut
    ? HANDLE_ROLE_COLORS.fieldBreakOutWhole
    : HANDLE_ROLE_COLORS.fieldBreakInWhole;
  const fields = node.fields && node.fields.length > 0
    ? node.fields
    : [{ id: 'fld_1', name: 'field_1', valueType: 'string' as const }];

  return (
    <div
      data-node-id={node.id}
      data-node-shape="field-break"
      data-break-direction={node.direction}
      className="relative w-full h-full rounded-sm flex flex-col justify-between select-none cursor-grab active:cursor-grabbing overflow-visible"
      style={{
        boxShadow: selected
          ? '0 0 0 2.5px var(--atax-theme-node-border-selected)'
          : undefined,
      }}
    >
      {/* Whole-object single handle: Left input for Break Output, Right output for Break Input */}
      {!node.hideHandles && (isBreakOut ? (
        <Handle
          id={`in-whole:${node.parentType}`}
          type="target"
          position={Position.Left}
          title={`Whole Input (${node.parentType})`}
          style={{
            top: '50%',
            backgroundColor: wholeColor,
            borderColor: 'var(--atax-theme-handle-border)',
          }}
          className="!w-3.5 !h-3.5 !border-2 !rounded-full"
        />
      ) : (
        <Handle
          id={`out-whole:${node.parentType}`}
          type="source"
          position={Position.Right}
          title={`Assembled Output (${node.parentType})`}
          style={{
            top: '50%',
            backgroundColor: wholeColor,
            borderColor: 'var(--atax-theme-handle-border)',
          }}
          className="!w-3.5 !h-3.5 !border-2 !rounded-full"
        />
      ))}

      {/* Per-field handles aligned vertically with each field row */}
      {!node.hideHandles && fields.map((f, idx) => {
        const handleId = buildFieldHandleId(node.direction, f.id, f.valueType);
        const topPx = 61 + idx * 34;
        const fieldColor = getHandleColor({ handleId, dataType: f.valueType });
        return (
          <Handle
            key={handleId}
            id={handleId}
            type={isBreakOut ? 'source' : 'target'}
            position={isBreakOut ? Position.Right : Position.Left}
            title={`${f.name} (${f.valueType})`}
            style={{
              top: `${topPx}px`,
              backgroundColor: fieldColor,
              borderColor: 'var(--atax-theme-handle-border)',
            }}
            className="!w-3.5 !h-3.5 !border-2 !rounded-full"
          />
        );
      })}

      {/* Header bar: height 38px */}
      <div
        className="relative z-10 h-[38px] px-3 flex items-center justify-between gap-2 border-b font-mono text-[10px]"
        style={{ borderColor: palette.dividerColor }}
      >
        <span
          className="inline-flex items-center gap-1.5 font-semibold uppercase tracking-wider truncate"
          style={{ color: wholeColor }}
        >
          {isBreakOut ? (
            <Split className="w-3.5 h-3.5 shrink-0" />
          ) : (
            <GitMerge className="w-3.5 h-3.5 shrink-0" />
          )}
          <span className="truncate" style={{ color: palette.titleColor }}>{node.title}</span>
        </span>
        <span
          className="px-1.5 py-px rounded-xs border text-[9px] uppercase shrink-0"
          style={{
            backgroundColor: palette.trackBg,
            borderColor: palette.dividerColor,
            color: palette.bodyColor,
          }}
        >
          {fields.length} {fields.length === 1 ? 'field' : 'fields'}
        </span>
      </div>

      {/* Field rows container: 8px top padding + 30px per row + 4px gap */}
      <div className="relative z-10 px-3 pt-[8px] pb-[4px] flex-1 flex flex-col gap-[4px]">
        {fields.map((f) => {
          const previewVal = isBreakOut
            ? node.extractedValues?.[f.id]
            : node.fieldValues?.[f.id];
          return (
            <div
              key={f.id}
              data-field-id={f.id}
              className="h-[30px] px-2 rounded-xs border flex items-center justify-between gap-2 font-mono text-[10px]"
              style={{
                backgroundColor: palette.trackBg,
                borderColor: palette.dividerColor,
              }}
            >
              <div className="min-w-0 flex items-center gap-1.5">
                <span className="font-semibold truncate" style={{ color: palette.titleColor }}>
                  {f.name}
                </span>
                <span
                  className="px-1 py-px rounded-xs text-[8px] uppercase shrink-0 border"
                  style={{
                    borderColor: palette.dividerColor,
                    color: palette.bodyColor,
                  }}
                >
                  {f.valueType}
                </span>
              </div>
              <span className="text-[9px] truncate max-w-[96px]" style={{ color: palette.mutedColor }}>
                {previewVal !== undefined && previewVal !== '' ? previewVal : isBreakOut ? '—' : 'unwired'}
              </span>
            </div>
          );
        })}
      </div>

      {/* Footer bar: height 30px */}
      <div
        className="relative z-10 h-[30px] px-3 flex items-center justify-between gap-2 text-[9px] font-mono border-t"
        style={{ borderColor: palette.dividerColor, color: palette.bodyColor }}
      >
        <span className="uppercase tracking-wider shrink-0" style={{ color: palette.mutedColor }}>
          {isBreakOut ? `In: ${node.parentType}` : `Out: ${node.parentType}`}
        </span>
        <span className="truncate" style={{ color: palette.titleColor }}>
          {isBreakOut
            ? node.upstreamWholeValue || 'Wire Getter -> In'
            : node.assembledValue || '{}'}
        </span>
      </div>
    </div>
  );
});

export type EnrichedEvalNodeData = EvalNodeItem & {
  customBodyColor?: string;
  customIconId?: string;
  hideHandles?: boolean;
  upstreamValue?: string | null;
  upstreamExpected?: string | null;
};

export const EvalFlowNode = React.memo(function EvalFlowNode({
  data,
  selected,
}: NodeProps) {
  const { theme } = useATAXTheme();
  const evalNode = data as unknown as EnrichedEvalNodeData;
  const palette = {
    ...getContrastTextPalette(theme.tokens.nodeEval),
    titleColor: theme.tokens.nodeText,
  };
  const evaluation = evaluateEvalNode({
    sourceValue: evalNode.upstreamValue ?? null,
    expectedValue: evalNode.upstreamExpected ?? evalNode.expectedValue,
    evaluatorScript: evalNode.evaluatorScript,
  });
  const effectiveStatus =
    evalNode.upstreamValue !== undefined ? evaluation.status : evalNode.lastStatus || 'pending';

  const outHandleColor =
    effectiveStatus === 'pass'
      ? HANDLE_ROLE_COLORS.evalPass
      : effectiveStatus === 'fail'
        ? HANDLE_ROLE_COLORS.evalFail
        : HANDLE_ROLE_COLORS.evalPending;
  const hasUsage = typeof evalNode.usageCount === 'number';
  const usageCount = evalNode.usageCount ?? 0;

  const titleLayout = computeNodeTitleLayout({
    title: evalNode.title,
    widthPx: Math.round((EVAL_NODE_SIZE.width - 80) * 0.52),
    heightPx: EVAL_NODE_SIZE.height - 20,
    compact: true,
  });

  return (
    <div
      data-node-id={evalNode.id}
      data-node-shape="eval-gate"
      data-eval-status={effectiveStatus}
      data-active-usage={evalNode.isActiveUsage ? 'true' : 'false'}
      data-usage-count={hasUsage ? usageCount : undefined}
      className={`relative w-full h-full rounded-sm select-none cursor-grab active:cursor-grabbing ${
        evalNode.isActiveUsage ? 'atax-usage-glow' : ''
      }`}
      style={{
        boxShadow: selected && !evalNode.isActiveUsage
          ? '0 0 0 2.5px var(--atax-theme-node-border-selected)'
          : undefined,
      }}
    >
      {hasUsage && (
        <span
          data-testid="eval-usage-count"
          title={`Evaluated ${usageCount} ${usageCount === 1 ? 'time' : 'times'} in task lifetime`}
          style={{
            backgroundColor: palette.trackBg,
            borderColor: evalNode.isActiveUsage ? HANDLE_ROLE_COLORS.evalPass : palette.dividerColor,
            color: usageCount > 0 || evalNode.isActiveUsage ? palette.titleColor : palette.mutedColor,
          }}
          className="absolute top-1.5 right-2 z-20 px-1.5 py-0.5 rounded-xs font-mono text-[9px] font-bold tabular-nums border"
        >
          {usageCount}×
        </span>
      )}
      {!evalNode.hideHandles && (
        <>
          <Handle
            id="exec-in"
            type="target"
            position={Position.Left}
            title="Execution Input (⚡) — evaluate intra-task step"
            style={{
              top: '18%',
              backgroundColor: HANDLE_ROLE_COLORS.execPin,
              borderColor: 'var(--atax-theme-handle-border)',
            }}
            className="!w-3 !h-3 !border-2 !rounded-xs"
          />
          <Handle
            id={`source-in:${evalNode.sourceType}`}
            type="target"
            position={Position.Left}
            style={{
              top: '46%',
              backgroundColor: HANDLE_ROLE_COLORS.evalSourceIn,
              borderColor: 'var(--atax-theme-handle-border)',
            }}
            className="!w-3.5 !h-3.5 !border-2 !rounded-full"
          />
          <span
            className="pointer-events-none absolute left-2.5 -translate-y-1/2 font-mono text-[8px] font-bold uppercase"
            style={{ top: '46%', color: HANDLE_ROLE_COLORS.evalSourceIn }}
          >
            Src
          </span>

          <Handle
            id={`expected-in:${evalNode.sourceType}`}
            type="target"
            position={Position.Left}
            style={{
              top: '76%',
              backgroundColor: HANDLE_ROLE_COLORS.evalExpectedIn,
              borderColor: 'var(--atax-theme-handle-border)',
            }}
            className="!w-3.5 !h-3.5 !border-2 !rounded-full"
          />
          <span
            className="pointer-events-none absolute left-2.5 -translate-y-1/2 font-mono text-[8px] font-bold uppercase"
            style={{ top: '76%', color: HANDLE_ROLE_COLORS.evalExpectedIn }}
          >
            Exp
          </span>
        </>
      )}

      <div className="relative z-10 w-full h-full flex flex-row items-center px-10 py-2.5">
        <div className="w-[64%] h-full flex items-center justify-center shrink-0 overflow-hidden">
          <SpriteIcon
            packId={evalNode.customIconId}
            fallbackRole="eval_node"
            state={resolveNodeSpriteState({
              evalStatus: effectiveStatus,
              isActive: Boolean(evalNode.isActiveUsage),
            })}
            size={88}
          />
        </div>
        <div className="w-[64%] h-full flex items-center justify-center min-w-0 overflow-hidden pl-1.5">
          <span
            title={evalNode.title}
            className="font-display w-full text-center"
            style={getNodeTitleWrapStyle(palette.titleColor, titleLayout)}
          >
            {evalNode.title}
          </span>
        </div>
      </div>

      {!evalNode.hideHandles && (
        <>
          <Handle
            id="exec-out"
            type="source"
            position={Position.Right}
            title="Execution Output (⚡) — fires only when Eval passes"
            style={{
              top: '18%',
              backgroundColor: HANDLE_ROLE_COLORS.execPin,
              borderColor: 'var(--atax-theme-handle-border)',
            }}
            className="!w-3 !h-3 !border-2 !rounded-xs"
          />
          <span
            className="pointer-events-none absolute right-2.5 -translate-y-1/2 font-mono text-[8px] font-bold uppercase"
            style={{ top: '56%', color: outHandleColor }}
          >
            Out
          </span>
          <Handle
            id={`gated-out:${evalNode.sourceType}`}
            type="source"
            position={Position.Right}
            style={{
              top: '56%',
              backgroundColor: outHandleColor,
              borderColor: 'var(--atax-theme-handle-border)',
            }}
            className="!w-3.5 !h-3.5 !border-2 !rounded-full"
          />
        </>
      )}

      <span
        data-testid={`eval-status-pill-${evalNode.id}`}
        title={evalNode.lastReason || evaluation.reason}
        className={`absolute bottom-1.5 left-1/2 -translate-x-1/2 z-20 px-1.5 py-0.5 rounded-xs font-mono text-[8px] font-bold uppercase border ${
          effectiveStatus === 'pass'
            ? 'bg-[#064E3B]/90 border-[#34D399]/60 text-[#A7F3D0]'
            : effectiveStatus === 'fail'
              ? 'bg-[#7F1D1D]/90 border-[#F87171]/60 text-[#FECACA]'
              : 'bg-black/50 border-white/15 text-[#CBD5E1]'
        }`}
      >
        {effectiveStatus === 'pass' ? '✓ Pass' : effectiveStatus === 'fail' ? '✕ Fail' : 'Pending'}
      </span>
    </div>
  );
});
