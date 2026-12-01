import React from 'react';
import { Handle, Position, type NodeProps } from '@xyflow/react';
import { Cpu, Trash2, Workflow } from 'lucide-react';
import { DEFAULT_NODE_BODY_COLORS } from '../utils/graphAnnotations';

export interface AttachedCapabilityNodeData extends Record<string, unknown> {
  id: string;
  scopeKey: string;
  kind: 'capability' | 'workflow';
  targetId: string;
  targetSlug?: string;
  title: string;
  description?: string;
  customBodyColor?: string;
  onDelete?: (id: string) => void;
}

export const AttachedCapabilityNode = React.memo(function AttachedCapabilityNode({
  data,
  selected,
}: NodeProps) {
  const item = data as unknown as AttachedCapabilityNodeData;
  const isWorkflow = item.kind === 'workflow';
  const accentColor = isWorkflow ? '#A78BFA' : '#DF6B3B';
  const bgColor = item.customBodyColor || DEFAULT_NODE_BODY_COLORS.attached_capability || '#1C1427';

  return (
    <div
      data-node-id={item.id}
      data-testid={`attached-capability-${item.id}`}
      style={{
        backgroundColor: bgColor,
        borderColor: selected ? accentColor : 'rgba(255, 255, 255, 0.12)',
        boxShadow: selected ? `0 0 0 2px ${accentColor}44, 0 8px 24px rgba(0,0,0,0.5)` : '0 4px 12px rgba(0,0,0,0.3)',
      }}
      className="group relative flex items-center justify-between w-[210px] h-[58px] px-3 rounded-lg border transition-all select-none"
    >
      <div className="flex items-center gap-2.5 min-w-0 flex-1">
        <div
          style={{ backgroundColor: `${accentColor}22`, color: accentColor }}
          className="flex items-center justify-center w-7 h-7 rounded-md shrink-0 border border-white/5"
        >
          {isWorkflow ? <Workflow size={15} /> : <Cpu size={15} />}
        </div>
        <div className="flex flex-col min-w-0 flex-1">
          <div className="flex items-center gap-1.5">
            <span
              style={{ color: accentColor }}
              className="text-[9px] font-mono uppercase tracking-wider font-semibold"
            >
              {isWorkflow ? 'Workflow' : 'Capability'}
            </span>
          </div>
          <span
            title={item.title}
            className="text-xs font-medium text-white/90 truncate leading-tight"
          >
            {item.title}
          </span>
        </div>
      </div>

      {item.onDelete && (
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            item.onDelete?.(item.id);
          }}
          className="opacity-0 group-hover:opacity-100 p-1 rounded hover:bg-red-500/20 text-white/40 hover:text-red-400 transition-opacity ml-1 shrink-0"
          title="Remove attached capability"
        >
          <Trash2 size={13} />
        </button>
      )}

      {/* Source handle connecting to in-cap:capabilities */}
      <Handle
        type="source"
        position={Position.Right}
        id="out-cap:capabilities"
        title="Capability output (connect to node Capabilities input)"
        style={{ backgroundColor: accentColor }}
        className="!w-3 !h-3 !border-2 !border-[#0A0D12] !-right-1.5 transition-transform hover:!scale-125 cursor-crosshair"
      />
    </div>
  );
});
