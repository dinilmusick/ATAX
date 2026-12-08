import React from 'react';
import { Handle, NodeResizer, Position, type NodeProps, type ResizeParams } from '@xyflow/react';
import { Activity, GripHorizontal, Link2, ListOrdered, Plus, StickyNote, Trash2, X } from 'lucide-react';
import {
  formatRuleSetText,
  GROUP_BOX_COLORS,
  parseRuleSetText,
  STICKY_NOTE_COLORS,
} from '../utils/graphAnnotations';
import type { StickyNoteType } from '../types/substrate';
import { Button } from './ui/Button';
import { OrbitingTagGlobes } from './OrbitingTagGlobes';

export interface StickyNoteNodeData extends Record<string, unknown> {
  id: string;
  noteType?: StickyNoteType;
  name?: string;
  text: string;
  rules?: string[];
  color: string;
  sourceNoteId?: string | null;
  isProxy?: boolean;
  readOnly?: boolean;
  isHeartbeat?: boolean;
  heartbeatAt?: string | null;
  activeContext?: boolean;
  usageCount?: number;
  domainTags?: string[];
  tagAnglesRad?: Record<string, number>;
  animationSeed?: number;
  disableFloat?: boolean;
  hideHandles?: boolean;
  onUpdateNoteType?: (id: string, noteType: StickyNoteType) => void;
  onUpdateRules?: (id: string, rules: string[]) => void;
  onUpdateName?: (id: string, name: string) => void;
  onUpdateText: (id: string, text: string) => void;
  onUpdateColor: (id: string, color: string) => void;
  onDelete: (id: string) => void;
  onResizeFinish?: (id: string, width: number, height: number, x: number, y: number) => void;
}

export const StickyNoteNode = React.memo(function StickyNoteNode({
  data,
  selected,
}: NodeProps) {
  const note = data as unknown as StickyNoteNodeData;
  const bg = note.color || STICKY_NOTE_COLORS[0].hex;
  const isReadOnly = Boolean(note.readOnly || note.isProxy || note.isHeartbeat);
  const noteType: StickyNoteType = note.noteType === 'rule_set' ? 'rule_set' : 'context';
  const isRuleSet = noteType === 'rule_set' && !note.isHeartbeat;
  const resolvedRules: string[] = isRuleSet
    ? Array.isArray(note.rules)
      ? note.rules
      : parseRuleSetText(note.text)
    : [];

  const commitRules = (nextRules: string[]) => {
    if (note.onUpdateRules) {
      note.onUpdateRules(note.id, nextRules);
    } else {
      note.onUpdateText(note.id, formatRuleSetText(nextRules));
    }
  };

  const outerRef = React.useRef<HTMLDivElement | null>(null);
  const [boxSize, setBoxSize] = React.useState<{ width: number; height: number }>({
    width: 220,
    height: 164,
  });

  React.useLayoutEffect(() => {
    const el = outerRef.current;
    if (!el) return;
    const measure = () => {
      const w = Math.max(170, Math.round(el.offsetWidth || 220));
      const h = Math.max(130, Math.round(el.offsetHeight || 164));
      setBoxSize((prev) => (prev.width === w && prev.height === h ? prev : { width: w, height: h }));
    };
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [resolvedRules.length, isRuleSet]);

  return (
    <div
      ref={outerRef}
      data-node-id={note.id}
      data-testid={`sticky-note-${note.id}`}
      data-note-type={isRuleSet ? 'rule_set' : 'context'}
      data-active-context={note.activeContext ? 'true' : 'false'}
      data-heartbeat-note={note.isHeartbeat ? 'true' : 'false'}
      data-proxy-note={note.isProxy ? 'true' : 'false'}
      data-usage-count={typeof note.usageCount === 'number' ? note.usageCount : undefined}
      className="relative w-full h-full"
    >
      {Array.isArray(note.domainTags) && note.domainTags.length > 0 && (
        <OrbitingTagGlobes
          tags={note.domainTags}
          tagAnglesRad={note.tagAnglesRad}
          animationSeed={note.animationSeed}
          accentColor={bg}
          radiusX={Math.round(boxSize.width * 0.5 + 18)}
          radiusY={Math.round(boxSize.height * 0.5 + 18)}
          compact
        />
      )}
      <NodeResizer
        isVisible={selected}
        minWidth={170}
        minHeight={130}
        lineStyle={{ borderColor: 'var(--atax-theme-canvas)', borderWidth: 1 }}
        handleStyle={{
          width: 8,
          height: 8,
          backgroundColor: 'var(--atax-theme-canvas)',
          border: '1px solid var(--atax-theme-node-text)',
        }}
        onResizeEnd={(_, params: ResizeParams) => {
          note.onResizeFinish?.(note.id, params.width, params.height, params.x, params.y);
        }}
      />

      <div
        className={`relative w-full h-full flex flex-col transition-shadow ${
          note.activeContext ? 'atax-context-glow' : ''
        }`}
        style={{
          backgroundColor: bg,
          color: 'var(--atax-theme-canvas)',
          clipPath: 'polygon(0 0, calc(100% - 18px) 0, 100% 18px, 100% 100%, 0 100%)',
          outline: note.activeContext
            ? '2px solid #4ADE80'
            : selected
            ? '2px solid var(--atax-theme-node-text)'
            : '1px solid rgba(24, 18, 15, 0.28)',
        }}
      >
        {/* Folded corner highlight */}
        <div
          aria-hidden="true"
          className="pointer-events-none absolute top-0 right-0 w-[18px] h-[18px]"
          style={{
            background: 'linear-gradient(225deg, rgba(24,18,15,0.22) 50%, rgba(255,255,255,0.35) 50%)',
          }}
        />

        {/* Header */}
        <div className="flex items-center justify-between gap-1.5 px-2.5 pt-2 pb-1.5 pr-6 border-b border-[var(--atax-theme-canvas)]/15 cursor-default">
          <span className="inline-flex items-center gap-1 font-mono text-[10px] font-bold uppercase tracking-wider text-[#2C221D] min-w-0 flex-1">
            {note.isHeartbeat ? (
              <Activity className="w-3 h-3 shrink-0 text-[#166534]" />
            ) : note.isProxy ? (
              <Link2 className="w-3 h-3 shrink-0 text-[#0369A1]" />
            ) : isRuleSet ? (
              <ListOrdered className="w-3 h-3 shrink-0 text-[#9A3412]" />
            ) : (
              <StickyNote className="w-3 h-3 shrink-0" />
            )}
            {!isReadOnly && note.onUpdateName ? (
              <input
                type="text"
                aria-label="Sticky note name"
                value={note.name || (isRuleSet ? 'Rule Set' : 'Context Note')}
                onChange={(e) => note.onUpdateName?.(note.id, e.target.value)}
                className="nodrag nowheel w-full bg-transparent font-mono text-[10px] font-bold uppercase tracking-wider text-[#2C221D] focus:outline-none focus:underline"
              />
            ) : (
              <span className="truncate">
                {note.name || (note.isHeartbeat ? 'Agent Heartbeat' : isRuleSet ? 'Rule Set' : 'Context Note')}
              </span>
            )}
          </span>
          {!note.isHeartbeat && !isReadOnly && note.onUpdateNoteType && (
            <div
              className="nodrag inline-flex items-center rounded-xs border border-[var(--atax-theme-canvas)]/25 overflow-hidden shrink-0"
              role="group"
              aria-label="Sticky note type"
            >
              <button
                type="button"
                onClick={() => note.onUpdateNoteType?.(note.id, 'context')}
                className={`px-1 py-px font-mono text-[8px] font-bold uppercase transition-colors ${
                  !isRuleSet
                    ? 'bg-[#2C221D] text-[#FEF08A]'
                    : 'bg-transparent text-[#3B2A23]/75 hover:bg-[#2C221D]/10'
                }`}
              >
                Ctx
              </button>
              <button
                type="button"
                onClick={() => note.onUpdateNoteType?.(note.id, 'rule_set')}
                className={`px-1 py-px font-mono text-[8px] font-bold uppercase transition-colors ${
                  isRuleSet
                    ? 'bg-[#9A3412] text-[#FFEDD5]'
                    : 'bg-transparent text-[#3B2A23]/75 hover:bg-[#9A3412]/10'
                }`}
              >
                Rules
              </button>
            </div>
          )}
          {isRuleSet && isReadOnly && (
            <span className="shrink-0 px-1 py-px rounded-xs bg-[#9A3412]/15 text-[#9A3412] font-mono text-[8px] font-bold uppercase">
              Rules
            </span>
          )}
          {note.isProxy && (
            <span className="shrink-0 px-1 py-px rounded-xs bg-[#0369A1]/15 text-[#075985] font-mono text-[8px] font-bold uppercase">
              Proxy
            </span>
          )}
          {note.isHeartbeat && (
            <span className="shrink-0 px-1 py-px rounded-xs bg-[#166534]/15 text-[#14532D] font-mono text-[8px] font-bold uppercase">
              Live
            </span>
          )}
          {!isReadOnly && (
            <div className="nodrag flex items-center gap-1 shrink-0">
              {STICKY_NOTE_COLORS.map((swatch) => {
                const isActive = bg.toLowerCase() === swatch.hex.toLowerCase();
                return (
                  <Button
                    key={swatch.hex}
                    variant="swatch"
                    size="none"
                    active={isActive}
                    aria-label={`Set sticky note color ${swatch.label}`}
                    title={swatch.label}
                    onClick={() => note.onUpdateColor(note.id, swatch.hex)}
                    className={`w-3 h-3 transition-transform ${
                      isActive
                        ? 'border-[var(--atax-theme-canvas)] ring-0 scale-125'
                        : 'border-[var(--atax-theme-canvas)]/35 hover:scale-110'
                    }`}
                    style={{ backgroundColor: swatch.hex }}
                  />
                );
              })}
              <Button
                variant="ghost"
                size="icon2xs"
                aria-label={`Delete sticky note ${note.id}`}
                title="Delete sticky note"
                onClick={() => note.onDelete(note.id)}
                className="ml-1 text-[#3B2A23] hover:text-[#B91C1C] hover:bg-transparent"
              >
                <Trash2 className="w-3 h-3" />
              </Button>
            </div>
          )}
        </div>

        {/* Body */}
        {isRuleSet ? (
          <div className="nodrag nowheel flex-1 w-full overflow-y-auto px-2.5 py-2 space-y-1.5">
            {resolvedRules.length === 0 ? (
              <div className="font-sans text-[11px] italic text-[#4A3E36]/75">
                {isReadOnly ? 'No constraints defined.' : 'Add numbered constraint rules below...'}
              </div>
            ) : (
              <ol className="list-none p-0 m-0 space-y-1" aria-label="Rule set constraints">
                {resolvedRules.map((rule, idx) => (
                  <li key={`${note.id}-rule-${idx}`} className="flex items-start gap-1.5 text-xs">
                    <span className="font-mono text-[10px] font-bold text-[#9A3412] pt-0.5 shrink-0 tabular-nums">
                      {idx + 1}.
                    </span>
                    {isReadOnly ? (
                      <span className="flex-1 font-sans text-xs font-medium leading-snug text-[var(--atax-theme-canvas)] break-words">
                        {rule}
                      </span>
                    ) : (
                      <>
                        <input
                          type="text"
                          aria-label={`Rule ${idx + 1}`}
                          value={rule}
                          onChange={(e) => {
                            const updated = [...resolvedRules];
                            updated[idx] = e.target.value;
                            commitRules(updated);
                          }}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter') {
                              e.preventDefault();
                              commitRules([...resolvedRules, '']);
                            }
                          }}
                          placeholder="Constraint statement..."
                          className="flex-1 min-w-0 bg-transparent border-b border-[var(--atax-theme-canvas)]/20 focus:border-[#9A3412] font-sans text-xs font-medium leading-snug text-[var(--atax-theme-canvas)] focus:outline-none"
                        />
                        <button
                          type="button"
                          aria-label={`Remove rule ${idx + 1}`}
                          onClick={() => {
                            const updated = resolvedRules.filter((_, i) => i !== idx);
                            commitRules(updated);
                          }}
                          className="shrink-0 p-0.5 text-[#3B2A23]/60 hover:text-[#B91C1C]"
                        >
                          <X className="w-3 h-3" />
                        </button>
                      </>
                    )}
                  </li>
                ))}
              </ol>
            )}
            {!isReadOnly && (
              <button
                type="button"
                data-testid={`sticky-add-rule-${note.id}`}
                onClick={() => commitRules([...resolvedRules, ''])}
                className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-xs border border-[#9A3412]/35 bg-[#9A3412]/10 hover:bg-[#9A3412]/20 font-mono text-[9px] font-bold uppercase text-[#7C2D12]"
              >
                <Plus className="w-2.5 h-2.5" />
                <span>Add Rule</span>
              </button>
            )}
          </div>
        ) : (
          <textarea
            aria-label="Sticky note text"
            value={note.text}
            readOnly={isReadOnly}
            onChange={(e) => {
              if (!isReadOnly) note.onUpdateText(note.id, e.target.value);
            }}
            placeholder={isReadOnly ? 'No persisted heartbeat yet.' : 'Write context note...'}
            className="nodrag nowheel flex-1 w-full resize-none bg-transparent px-2.5 py-2 font-sans text-xs font-medium leading-relaxed text-[var(--atax-theme-canvas)] placeholder:text-[#4A3E36]/70 focus:outline-none"
          />
        )}

        {( (note.isHeartbeat && note.heartbeatAt) || typeof note.usageCount === 'number' ) && (
          <div className="px-2.5 py-1 border-t border-[var(--atax-theme-canvas)]/15 flex items-center justify-between gap-2 font-mono text-[9px] text-[#3B2A23]">
            <span className="truncate">
              {note.isHeartbeat && note.heartbeatAt
                ? `Heartbeat: ${new Date(note.heartbeatAt).toLocaleString()}`
                : note.activeContext
                  ? 'Active Context'
                  : 'Task Context'}
            </span>
            {typeof note.usageCount === 'number' && (
              <span
                data-testid="sticky-usage-count"
                title={`Used ${note.usageCount} ${note.usageCount === 1 ? 'time' : 'times'} in task lifetime`}
                className={`shrink-0 px-1 py-px rounded-xs font-bold tabular-nums border ${
                  note.activeContext
                    ? 'bg-[#14532D] border-[#166534] text-[#DCFCE7]'
                    : note.usageCount > 0
                      ? 'bg-[var(--atax-theme-canvas)]/15 border-[var(--atax-theme-canvas)]/35 text-[var(--atax-theme-canvas)]'
                      : 'bg-[var(--atax-theme-canvas)]/5 border-[var(--atax-theme-canvas)]/15 text-[#3B2A23]/75'
                }`}
              >
                {note.usageCount}×
              </span>
            )}
          </div>
        )}
      </div>

      {!note.isHeartbeat && !note.hideHandles && (
        <Handle
          id="out-ctx:context"
          type="source"
          position={Position.Right}
          title="Context output (drag to connect to node Context input)"
          style={{ top: '54%', backgroundColor: '#CA8A04', borderColor: 'var(--atax-theme-canvas)' }}
          className="!w-3.5 !h-3.5 !border-2 !rounded-full"
        />
      )}
    </div>
  );
});

export interface GroupBoxNodeData extends Record<string, unknown> {
  id: string;
  title: string;
  color: string;
  readOnly?: boolean;
  disableFloat?: boolean;
  onUpdateTitle: (id: string, title: string) => void;
  onUpdateColor: (id: string, color: string) => void;
  onDelete: (id: string) => void;
  onResizeFinish?: (id: string, width: number, height: number, x: number, y: number) => void;
}

function hexToRgba(hex: string, alpha: number): string {
  const clean = hex.trim().replace(/^#/, '');
  if (!/^[0-9a-f]{6}$/i.test(clean)) return `rgba(224, 72, 25, ${alpha})`;
  const r = parseInt(clean.slice(0, 2), 16);
  const g = parseInt(clean.slice(2, 4), 16);
  const b = parseInt(clean.slice(4, 6), 16);
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

export const GroupBoxNode = React.memo(function GroupBoxNode({ data, selected }: NodeProps) {
  const box = data as unknown as GroupBoxNodeData;
  const accent = box.color || GROUP_BOX_COLORS[0].hex;
  const isReadOnly = Boolean(box.readOnly);

  return (
    <div
      data-node-id={box.id}
      data-testid={`group-box-${box.id}`}
      className="relative w-full h-full rounded-sm flex flex-col"
      style={{
        backgroundColor: hexToRgba(accent, 0.08),
        border: `${selected ? '2px' : '1.5px'} dashed ${accent}`,
        boxShadow: selected ? `0 0 0 2px ${hexToRgba(accent, 0.28)}` : 'none',
      }}
    >
      <NodeResizer
        isVisible={selected && !isReadOnly}
        minWidth={260}
        minHeight={180}
        lineStyle={{ borderColor: accent, borderWidth: 1.5 }}
        handleStyle={{
          width: 9,
          height: 9,
          backgroundColor: accent,
          border: '1px solid var(--atax-theme-canvas)',
        }}
        onResizeEnd={(_, params: ResizeParams) => {
          box.onResizeFinish?.(box.id, params.width, params.height, params.x, params.y);
        }}
      />

      {/* Top Group Header Bar */}
      <div
        className="flex items-center justify-between gap-2 px-3 py-1.5 border-b cursor-grab active:cursor-grabbing"
        style={{
          backgroundColor: hexToRgba(accent, 0.16),
          borderColor: hexToRgba(accent, 0.45),
        }}
      >
        <div className="flex items-center gap-1.5 min-w-0 flex-1">
          <GripHorizontal className="w-3.5 h-3.5 shrink-0" style={{ color: accent }} />
          {isReadOnly ? (
            <span className="font-mono text-xs font-bold uppercase tracking-wider text-[var(--atax-theme-node-text)] truncate">
              {box.title}
            </span>
          ) : (
            <input
              type="text"
              aria-label="Grouping box title"
              value={box.title}
              onChange={(e) => box.onUpdateTitle(box.id, e.target.value)}
              className="nodrag nowheel w-full bg-transparent font-mono text-xs font-bold uppercase tracking-wider text-[var(--atax-theme-node-text)] focus:outline-none focus:underline"
            />
          )}
        </div>

        {!isReadOnly && (
          <div className="nodrag flex items-center gap-1 shrink-0">
            {GROUP_BOX_COLORS.map((swatch) => {
              const isActive = accent.toLowerCase() === swatch.hex.toLowerCase();
              return (
                <Button
                  key={swatch.hex}
                  variant="swatch"
                  size="none"
                  active={isActive}
                  aria-label={`Set group box color ${swatch.label}`}
                  title={swatch.label}
                  onClick={() => box.onUpdateColor(box.id, swatch.hex)}
                  className={`w-3 h-3 transition-transform ${
                    isActive
                      ? 'border-[var(--atax-theme-node-text)] ring-0 scale-125'
                      : 'border-white/30 hover:scale-110'
                  }`}
                  style={{ backgroundColor: swatch.hex }}
                />
              );
            })}
            <Button
              variant="ghost"
              size="icon2xs"
              aria-label={`Delete grouping box ${box.id}`}
              title="Delete grouping box"
              onClick={() => box.onDelete(box.id)}
              className="ml-1 text-[var(--atax-theme-text-muted)] hover:text-[#F87171] hover:bg-transparent"
            >
              <Trash2 className="w-3.5 h-3.5" />
            </Button>
          </div>
        )}
      </div>
    </div>
  );
});
