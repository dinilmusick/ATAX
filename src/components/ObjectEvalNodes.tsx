import React from 'react';
import { Handle, Position, type NodeProps } from '@xyflow/react';
import { GitMerge, Split } from 'lucide-react';
import type { EvalNodeItem, FieldBreakNodeItem, ObjectVariableItem } from '../types/substrate';
import { DEFAULT_NODE_BODY_COLORS } from '../utils/graphAnnotations';
import { evaluateEvalNode } from '../utils/executionProjection';
import { buildFieldHandleId } from '../utils/graphFields';
import { getContrastTextPalette } from '../utils/deadlineHighlight';
import { computeNodeTitleLayout, getNodeTitleWrapStyle } from '../utils/nodeTypography';
import { resolveNodeSpriteState } from '../utils/spriteIcons';
import { SpriteIcon } from './SpriteIcon';
import { resolveThemedNodeColor, useATAXTheme } from '../theme/ATAXTheme';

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
  const fill = resolveThemedNodeColor(
    variable.customBodyColor,
    DEFAULT_NODE_BODY_COLORS.object_variable,
    theme.tokens.nodeObject
  );
  const palette = getContrastTextPalette(fill);
  const baseStroke = variable.isActiveUsage ? '#2DD4BF' : op === 'set' ? '#F59E0B' : '#14B8A6';
  const stroke = selected ? (op === 'set' ? '#FDE68A' : '#5EEAD4') : baseStroke;
  const hasUsage = typeof variable.usageCount === 'number';
  const usageCount = variable.usageCount ?? 0;
  const titleLayout = computeNodeTitleLayout({
    title: variable.name,
    widthPx: OBJECT_VARIABLE_NODE_SIZE.width - 56,
    heightPx: OBJECT_VARIABLE_NODE_SIZE.height,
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
      className={`relative w-full h-full rounded-sm flex flex-col justify-between px-7 py-2.5 select-none cursor-grab active:cursor-grabbing ${
        variable.isActiveUsage ? 'atax-usage-glow' : ''
      }`}
      style={{
        backgroundColor: fill,
        border: `${selected || variable.isActiveUsage ? 2 : 1.5}px solid ${stroke}`,
        boxShadow: variable.isActiveUsage
          ? undefined
          : selected
            ? `0 0 0 3px ${op === 'set' ? 'rgba(245, 158, 11, 0.25)' : 'rgba(20, 184, 166, 0.25)'}`
            : undefined,
      }}
    >
      {hasUsage && (
        <span
          data-testid="variable-usage-count"
          title={`Used ${usageCount} ${usageCount === 1 ? 'time' : 'times'} in task lifetime`}
          className={`absolute top-1.5 right-2 z-10 px-1.5 py-0.5 rounded-xs font-mono text-[9px] font-bold tabular-nums border ${
            variable.isActiveUsage
              ? 'bg-[#042F2E]/90 border-[#2DD4BF] text-[#99F6E4]'
              : usageCount > 0
                ? 'bg-black/50 border-white/25 text-[#FDE68A]'
                : 'bg-black/30 border-white/10 text-white/55'
          }`}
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
            style={{ top: '50%', backgroundColor: '#F59E0B', borderColor: fill }}
            className="!w-3.5 !h-3.5 !border-2 !rounded-full"
          />
          <span
            className="pointer-events-none absolute left-2 -translate-y-1/2 font-mono text-[8px] font-bold uppercase text-[#FCD34D]"
            style={{ top: '50%' }}
          >
            Set
          </span>
        </>
      )}

      <div className="relative z-10 flex-[2] flex items-center justify-center min-h-0">
        <SpriteIcon
          packId={variable.customIconId}
          fallbackRole="object_variable"
          state={resolveNodeSpriteState({
            isActive: Boolean(variable.isActiveUsage),
            status: variable.isActiveUsage ? 'active' : 'idle',
          })}
          size={46}
        />
      </div>

      <div className="relative z-10 flex-1 flex items-center justify-center text-center min-h-0">
        <span
          title={variable.name}
          className="font-display w-full text-center"
          style={getNodeTitleWrapStyle(palette.titleColor, titleLayout)}
        >
          {variable.name}
        </span>
      </div>

      {showGet && !variable.hideHandles && (
        <>
          <span
            className="pointer-events-none absolute right-2 -translate-y-1/2 font-mono text-[8px] font-bold uppercase text-[#5EEAD4]"
            style={{ top: '50%' }}
          >
            Get
          </span>
          <Handle
            id={`get:${variable.valueType}`}
            type="source"
            position={Position.Right}
            style={{ top: '50%', backgroundColor: '#14B8A6', borderColor: fill }}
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
  const fill = resolveThemedNodeColor(
    node.customBodyColor,
    DEFAULT_NODE_BODY_COLORS.field_break,
    theme.tokens.nodeObject
  );
  const palette = getContrastTextPalette(fill);
  const isBreakOut = node.direction === 'break_output';
  const stroke = selected
    ? isBreakOut
      ? '#BAE6FD'
      : '#FDE68A'
    : isBreakOut
      ? '#38BDF8'
      : '#F59E0B';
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
        backgroundColor: fill,
        border: `${selected ? 2 : 1.5}px solid ${stroke}`,
        boxShadow: selected
          ? `0 0 0 3px ${isBreakOut ? 'rgba(56, 189, 248, 0.25)' : 'rgba(245, 158, 11, 0.25)'}`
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
          style={{ top: '50%', backgroundColor: '#38BDF8', borderColor: fill }}
          className="!w-3.5 !h-3.5 !border-2 !rounded-full"
        />
      ) : (
        <Handle
          id={`out-whole:${node.parentType}`}
          type="source"
          position={Position.Right}
          title={`Assembled Output (${node.parentType})`}
          style={{ top: '50%', backgroundColor: '#F59E0B', borderColor: fill }}
          className="!w-3.5 !h-3.5 !border-2 !rounded-full"
        />
      ))}

      {/* Per-field handles aligned vertically with each field row */}
      {!node.hideHandles && fields.map((f, idx) => {
        const handleId = buildFieldHandleId(node.direction, f.id, f.valueType);
        const topPx = 61 + idx * 34;
        return (
          <Handle
            key={handleId}
            id={handleId}
            type={isBreakOut ? 'source' : 'target'}
            position={isBreakOut ? Position.Right : Position.Left}
            title={`${f.name} (${f.valueType})`}
            style={{
              top: `${topPx}px`,
              backgroundColor: stroke,
              borderColor: fill,
            }}
            className="!w-3.5 !h-3.5 !border-2 !rounded-full"
          />
        );
      })}

      {/* Header bar: height 38px */}
      <div className="relative z-10 h-[38px] px-3 flex items-center justify-between gap-2 border-b border-white/10 font-mono text-[10px]">
        <span
          className={`inline-flex items-center gap-1.5 font-semibold uppercase tracking-wider truncate ${
            isBreakOut ? 'text-[#7DD3FC]' : 'text-[#FCD34D]'
          }`}
        >
          {isBreakOut ? (
            <Split className="w-3.5 h-3.5 shrink-0" />
          ) : (
            <GitMerge className="w-3.5 h-3.5 shrink-0" />
          )}
          <span className="truncate" style={{ color: palette.titleColor }}>{node.title}</span>
        </span>
        <span className="px-1.5 py-px rounded-xs bg-black/30 border border-white/15 text-[#E2E8F0] text-[9px] uppercase shrink-0">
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
              className="h-[30px] px-2 rounded-xs bg-black/25 border border-white/10 flex items-center justify-between gap-2 font-mono text-[10px]"
            >
              <div className="min-w-0 flex items-center gap-1.5">
                <span className="font-semibold text-[#F7F3EC] truncate">{f.name}</span>
                <span className="px-1 py-px rounded-xs bg-white/10 text-[#CBD5E1] text-[8px] uppercase shrink-0">
                  {f.valueType}
                </span>
              </div>
              <span className="text-[9px] text-[#94A3B8] truncate max-w-[96px]">
                {previewVal !== undefined && previewVal !== '' ? previewVal : isBreakOut ? '—' : 'unwired'}
              </span>
            </div>
          );
        })}
      </div>

      {/* Footer bar: height 30px */}
      <div className="relative z-10 h-[30px] px-3 flex items-center justify-between gap-2 text-[9px] font-mono text-[#CBD5E1] border-t border-white/10">
        <span className="uppercase tracking-wider text-[#94A3B8] shrink-0">
          {isBreakOut ? `In: ${node.parentType}` : `Out: ${node.parentType}`}
        </span>
        <span className="truncate text-[#E2E8F0]">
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
  const fill = resolveThemedNodeColor(
    evalNode.customBodyColor,
    DEFAULT_NODE_BODY_COLORS.eval_node,
    theme.tokens.nodeEval
  );
  const palette = getContrastTextPalette(fill);
  const evaluation = evaluateEvalNode({
    sourceValue: evalNode.upstreamValue ?? null,
    expectedValue: evalNode.upstreamExpected ?? evalNode.expectedValue,
    evaluatorScript: evalNode.evaluatorScript,
  });
  const effectiveStatus =
    evalNode.upstreamValue !== undefined ? evaluation.status : evalNode.lastStatus || 'pending';

  const stroke =
    evalNode.isActiveUsage
      ? '#2DD4BF'
      : effectiveStatus === 'pass'
        ? '#4ADE80'
        : effectiveStatus === 'fail'
          ? '#F87171'
          : selected
            ? '#E9D5FF'
            : '#A855F7';
  const hasUsage = typeof evalNode.usageCount === 'number';
  const usageCount = evalNode.usageCount ?? 0;

  const titleLayout = computeNodeTitleLayout({
    title: evalNode.title,
    widthPx: EVAL_NODE_SIZE.width - 76,
    heightPx: EVAL_NODE_SIZE.height,
    compact: true,
  });

  return (
    <div
      data-node-id={evalNode.id}
      data-node-shape="eval-gate"
      data-eval-status={effectiveStatus}
      data-active-usage={evalNode.isActiveUsage ? 'true' : 'false'}
      data-usage-count={hasUsage ? usageCount : undefined}
      className={`relative w-full h-full rounded-sm flex flex-col justify-between px-9 py-3 select-none cursor-grab active:cursor-grabbing ${
        evalNode.isActiveUsage ? 'atax-usage-glow' : ''
      }`}
      style={{
        backgroundColor: fill,
        border: `${selected || evalNode.isActiveUsage ? 2 : 1.75}px solid ${stroke}`,
      }}
    >
      {hasUsage && (
        <span
          data-testid="eval-usage-count"
          title={`Evaluated ${usageCount} ${usageCount === 1 ? 'time' : 'times'} in task lifetime`}
          className={`absolute top-1.5 right-2 z-10 px-1.5 py-0.5 rounded-xs font-mono text-[9px] font-bold tabular-nums border ${
            evalNode.isActiveUsage
              ? 'bg-[#042F2E]/90 border-[#2DD4BF] text-[#99F6E4]'
              : usageCount > 0
                ? 'bg-black/50 border-white/25 text-[#FDE68A]'
                : 'bg-black/30 border-white/10 text-white/55'
          }`}
        >
          {usageCount}×
        </span>
      )}
      {!evalNode.hideHandles && (
        <>
          <Handle
            id={`source-in:${evalNode.sourceType}`}
            type="target"
            position={Position.Left}
            style={{ top: '36%', backgroundColor: '#C084FC', borderColor: fill }}
            className="!w-3.5 !h-3.5 !border-2 !rounded-full"
          />
          <span
            className="pointer-events-none absolute left-2.5 -translate-y-1/2 font-mono text-[8px] font-bold uppercase text-[#D8B4FE]"
            style={{ top: '36%' }}
          >
            Src
          </span>

          <Handle
            id={`expected-in:${evalNode.sourceType}`}
            type="target"
            position={Position.Left}
            style={{ top: '68%', backgroundColor: '#F59E0B', borderColor: fill }}
            className="!w-3.5 !h-3.5 !border-2 !rounded-full"
          />
          <span
            className="pointer-events-none absolute left-2.5 -translate-y-1/2 font-mono text-[8px] font-bold uppercase text-[#FCD34D]"
            style={{ top: '68%' }}
          >
            Exp
          </span>
        </>
      )}

      <div className="relative z-10 flex-[2] flex items-center justify-center min-h-0">
        <SpriteIcon
          packId={evalNode.customIconId}
          fallbackRole="eval_node"
          state={resolveNodeSpriteState({
            evalStatus: effectiveStatus,
            isActive: Boolean(evalNode.isActiveUsage),
          })}
          size={48}
        />
      </div>

      <div className="relative z-10 flex-1 flex items-center justify-center text-center min-h-0">
        <span
          title={evalNode.title}
          className="font-display w-full text-center"
          style={getNodeTitleWrapStyle(palette.titleColor, titleLayout)}
        >
          {evalNode.title}
        </span>
      </div>

      {!evalNode.hideHandles && (
        <>
          <span
            className="pointer-events-none absolute right-2.5 -translate-y-1/2 font-mono text-[8px] font-bold uppercase"
            style={{ top: '50%', color: stroke }}
          >
            Out
          </span>
          <Handle
            id={`gated-out:${evalNode.sourceType}`}
            type="source"
            position={Position.Right}
            style={{
              top: '50%',
              backgroundColor: effectiveStatus === 'fail' ? '#64748B' : stroke,
              borderColor: fill,
            }}
            className="!w-3.5 !h-3.5 !border-2 !rounded-full"
          />
        </>
      )}
    </div>
  );
});
