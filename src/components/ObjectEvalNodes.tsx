import React from 'react';
import { Handle, Position, type NodeProps } from '@xyflow/react';
import { Box, CheckCircle2, Clock3, ShieldCheck, XCircle } from 'lucide-react';
import type { EvalNodeItem, ObjectVariableItem } from '../types/substrate';
import { DEFAULT_NODE_BODY_COLORS } from '../utils/graphAnnotations';
import { evaluateEvalNode } from '../utils/executionProjection';

export const OBJECT_VARIABLE_NODE_SIZE = { width: 244, height: 126 };
export const EVAL_NODE_SIZE = { width: 268, height: 146 };

export type EnrichedObjectVariableNodeData = ObjectVariableItem & {
  customBodyColor?: string;
  onUpdateValue?: (id: string, value: string) => void;
};

export const ObjectVariableNode = React.memo(function ObjectVariableNode({
  data,
  selected,
}: NodeProps) {
  const variable = data as unknown as EnrichedObjectVariableNodeData;
  const op = variable.operation || 'both';
  const showSet = op === 'set' || op === 'both';
  const showGet = op === 'get' || op === 'both';
  const fill = variable.customBodyColor || DEFAULT_NODE_BODY_COLORS.object_variable;
  const baseStroke = op === 'set' ? '#F59E0B' : '#14B8A6';
  const stroke = selected ? (op === 'set' ? '#FDE68A' : '#5EEAD4') : baseStroke;

  return (
    <div
      data-node-id={variable.id}
      data-node-shape="object-variable"
      data-var-operation={op}
      className="relative w-full h-full rounded-sm flex flex-col justify-between p-3 select-none cursor-grab active:cursor-grabbing"
      style={{
        backgroundColor: fill,
        border: `${selected ? 2 : 1.5}px solid ${stroke}`,
        boxShadow: selected
          ? `0 0 0 3px ${op === 'set' ? 'rgba(245, 158, 11, 0.25)' : 'rgba(20, 184, 166, 0.25)'}`
          : undefined,
      }}
    >
      {showSet && (
        <>
          <Handle
            id={`set:${variable.valueType}`}
            type="target"
            position={Position.Left}
            style={{ top: '55%', backgroundColor: '#F59E0B', borderColor: fill }}
            className="!w-3.5 !h-3.5 !border-2 !rounded-full"
          />
          <span
            className="pointer-events-none absolute left-2.5 -translate-y-1/2 font-mono text-[9px] font-bold uppercase text-[#FCD34D]"
            style={{ top: '55%' }}
          >
            Set
          </span>
        </>
      )}

      <div className="flex items-center justify-between gap-2 text-[10px] font-mono">
        <span
          className={`inline-flex items-center gap-1 font-semibold uppercase tracking-wider truncate ${
            op === 'set' ? 'text-[#FCD34D]' : 'text-[#5EEAD4]'
          }`}
        >
          <Box className="w-3.5 h-3.5 shrink-0" />
          <span>
            {op === 'get' ? 'Get' : op === 'set' ? 'Set' : 'Var'} · {variable.ownerScope}
          </span>
        </span>
        <span className="px-1.5 py-px rounded-xs bg-[#0F2428] border border-[#14B8A6]/40 text-[#99F6E4] text-[9px] uppercase">
          {variable.valueType}
        </span>
      </div>

      <div className={`${showSet ? 'pl-6' : 'pl-1'} ${showGet ? 'pr-6' : 'pr-1'} my-auto`}>
        <div className="font-display text-xs font-bold text-[#F7F3EC] truncate">
          {variable.name}
        </div>
        <input
          type="text"
          aria-label={`Value for ${variable.name}`}
          value={variable.value}
          onChange={(e) => variable.onUpdateValue?.(variable.id, e.target.value)}
          placeholder={`<${variable.valueType}>`}
          className="nodrag nowheel mt-1 w-full bg-[#0A191C] border border-[#234E52] px-2 py-0.5 rounded-xs font-mono text-[10px] text-[#E2E8F0] focus:outline-none focus:border-[#5EEAD4]"
        />
      </div>

      <div className="flex items-center justify-between text-[9px] font-mono text-[#94A3B8] border-t border-white/10 pt-1">
        <span className="truncate">Scope: {variable.ownerScope}</span>
        <span className={`font-semibold ${op === 'set' ? 'text-[#FCD34D]' : 'text-[#5EEAD4]'}`}>
          {op === 'get' ? 'Get Value' : op === 'set' ? 'Set Value' : 'Get / Set'}
        </span>
      </div>

      {showGet && (
        <>
          <span
            className="pointer-events-none absolute right-2.5 -translate-y-1/2 font-mono text-[9px] font-bold uppercase text-[#5EEAD4]"
            style={{ top: '55%' }}
          >
            Get
          </span>
          <Handle
            id={`get:${variable.valueType}`}
            type="source"
            position={Position.Right}
            style={{ top: '55%', backgroundColor: '#14B8A6', borderColor: fill }}
            className="!w-3.5 !h-3.5 !border-2 !rounded-full"
          />
        </>
      )}
    </div>
  );
});

export type EnrichedEvalNodeData = EvalNodeItem & {
  customBodyColor?: string;
  upstreamValue?: string | null;
  upstreamExpected?: string | null;
};

export const EvalFlowNode = React.memo(function EvalFlowNode({
  data,
  selected,
}: NodeProps) {
  const evalNode = data as unknown as EnrichedEvalNodeData;
  const fill = evalNode.customBodyColor || DEFAULT_NODE_BODY_COLORS.eval_node;
  const evaluation = evaluateEvalNode({
    sourceValue: evalNode.upstreamValue ?? null,
    expectedValue: evalNode.upstreamExpected ?? evalNode.expectedValue,
    evaluatorScript: evalNode.evaluatorScript,
  });
  const effectiveStatus =
    evalNode.upstreamValue !== undefined ? evaluation.status : evalNode.lastStatus || 'pending';

  const stroke =
    effectiveStatus === 'pass'
      ? '#4ADE80'
      : effectiveStatus === 'fail'
      ? '#F87171'
      : selected
      ? '#E9D5FF'
      : '#A855F7';

  return (
    <div
      data-node-id={evalNode.id}
      data-node-shape="eval-gate"
      data-eval-status={effectiveStatus}
      className="relative w-full h-full rounded-sm flex flex-col justify-between p-3 select-none cursor-grab active:cursor-grabbing"
      style={{
        backgroundColor: fill,
        border: `${selected ? 2 : 1.75}px solid ${stroke}`,
      }}
    >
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

      <div className="flex items-center justify-between gap-2 text-[10px] font-mono">
        <span className="inline-flex items-center gap-1 text-[#E9D5FF] font-semibold uppercase tracking-wider truncate">
          <ShieldCheck className="w-3.5 h-3.5 shrink-0" style={{ color: stroke }} />
          <span>Eval · {evalNode.sourceType}</span>
        </span>
        <span
          className="inline-flex items-center gap-1 px-1.5 py-px rounded-xs text-[9px] font-bold uppercase"
          style={{
            backgroundColor: 'rgba(0,0,0,0.3)',
            color: stroke,
          }}
        >
          {effectiveStatus === 'pass' ? (
            <CheckCircle2 className="w-3 h-3" />
          ) : effectiveStatus === 'fail' ? (
            <XCircle className="w-3 h-3" />
          ) : (
            <Clock3 className="w-3 h-3" />
          )}
          <span>{effectiveStatus}</span>
        </span>
      </div>

      <div className="pl-7 pr-9 my-auto space-y-0.5">
        <div className="font-display text-xs font-bold text-[#F7F3EC] truncate">
          {evalNode.title}
        </div>
        <div className="font-mono text-[10px] text-[#CBD5E1] truncate">
          fn: {evalNode.evaluatorScript || 'equals'}
        </div>
        <div className="font-mono text-[9px] text-[#94A3B8] truncate">
          exp: {evalNode.expectedValue || '(non-empty)'}
        </div>
      </div>

      <div className="flex items-center justify-between text-[9px] font-mono text-[#CBD5E1] border-t border-white/10 pt-1">
        <span className="truncate">
          {effectiveStatus === 'pass'
            ? 'Released downstream'
            : effectiveStatus === 'fail'
            ? 'Blocked downstream'
            : 'Waiting for input'}
        </span>
      </div>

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
    </div>
  );
});
