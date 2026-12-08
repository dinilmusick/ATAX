import React, { useEffect, useMemo } from 'react';
import { useViewport } from '@xyflow/react';
import { Check, Sparkles, Workflow, Cpu, X, ChevronRight, ChevronLeft } from 'lucide-react';
import type { ProximityGhostWire } from '../utils/domainSpace';
import type { PredictiveCapabilitySuggestion } from '../types/substrate';

export interface PredictiveGhostLayerProps {
  /** Selected node anchor (canvas coordinates) for Tab predictive capability/workflow ghosts */
  selectedNodeAnchor: {
    id: string;
    title: string;
    kind: 'vision' | 'goal' | string;
    x: number;
    y: number;
    width?: number;
    height?: number;
  } | null;
  /** Whether Tab predictive ghost suggestions are active */
  predictiveActive: boolean;
  /** Current page/scenario index (cycled with Tab / Shift+Tab) */
  scenarioIndex: number;
  /** Ranked capability & workflow suggestions from 64D distorted semantic space */
  suggestions: PredictiveCapabilitySuggestion[];
  /** Number of distorted tags in the active 64D semantic fabric */
  fabricDistortedTags?: number;
  /** Proximity magnetic ghost wires between nearby compatible nodes */
  ghostWires: ProximityGhostWire[];
  /** Callbacks */
  onTogglePredictive: (next: boolean) => void;
  onCycleScenario: (delta: number) => void;
  onSolidifySuggestion: (suggestion: PredictiveCapabilitySuggestion) => void;
  onSolidifyAllSuggestions: (visible: PredictiveCapabilitySuggestion[]) => void;
  onSolidifyGhostWire: (wire: ProximityGhostWire) => void;
}

const GHOSTS_PER_PAGE = 3;

/**
 * Renders both Skipo/Aiko/Kone predictive UI mechanisms inside the React Flow canvas:
 *  1. Proximity Magnetic Ghost Wires + circular midpoint Solidify button
 *  2. Tab-triggered Semantic Ghost Suggestion Nodes (Capabilities + Workflows) + HUD bar
 */
export const PredictiveGhostLayer = React.memo(function PredictiveGhostLayer({
  selectedNodeAnchor,
  predictiveActive,
  scenarioIndex,
  suggestions,
  fabricDistortedTags = 0,
  ghostWires,
  onTogglePredictive,
  onCycleScenario,
  onSolidifySuggestion,
  onSolidifyAllSuggestions,
  onSolidifyGhostWire,
}: PredictiveGhostLayerProps) {
  const { x: vpX, y: vpY, zoom } = useViewport();

  // Keyboard listener: Tab opens/cycles predictive ghost suggestions, Esc closes
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      const activeEl = document.activeElement as HTMLElement | null;
      if (
        activeEl &&
        (['INPUT', 'TEXTAREA', 'SELECT'].includes(activeEl.tagName) || activeEl.isContentEditable)
      ) {
        return;
      }
      if (!selectedNodeAnchor) return;

      if (e.key === 'Tab') {
        e.preventDefault();
        e.stopPropagation();
        if (!predictiveActive) {
          onTogglePredictive(true);
        } else {
          onCycleScenario(e.shiftKey ? -1 : 1);
        }
        return;
      }

      if (predictiveActive && e.key === 'Escape') {
        e.preventDefault();
        onTogglePredictive(false);
      }
    };

    window.addEventListener('keydown', handleKeyDown, { capture: true });
    return () => window.removeEventListener('keydown', handleKeyDown, { capture: true });
  }, [selectedNodeAnchor, predictiveActive, onTogglePredictive, onCycleScenario]);

  const totalPages = Math.max(1, Math.ceil(suggestions.length / GHOSTS_PER_PAGE));
  const safePage = ((scenarioIndex % totalPages) + totalPages) % totalPages;

  const visibleGhosts = useMemo(() => {
    if (!predictiveActive || !selectedNodeAnchor || suggestions.length === 0) return [];
    const start = safePage * GHOSTS_PER_PAGE;
    return suggestions.slice(start, start + GHOSTS_PER_PAGE);
  }, [predictiveActive, selectedNodeAnchor, suggestions, safePage]);

  // Compute canvas coordinates for visible ghost suggestion cards to the right of the selected node
  const placedGhosts = useMemo(() => {
    if (!selectedNodeAnchor || visibleGhosts.length === 0) return [];
    const anchorW = selectedNodeAnchor.width ?? 270;
    const anchorH = selectedNodeAnchor.height ?? 140;
    const originX = selectedNodeAnchor.x + anchorW;
    const originY = selectedNodeAnchor.y + anchorH / 2;
    const gapX = 110;
    const spacingY = 124;
    const totalH = (visibleGhosts.length - 1) * spacingY;

    return visibleGhosts.map((item, idx) => {
      const gx = originX + gapX;
      const gy = originY - totalH / 2 + idx * spacingY - 46;
      return {
        item,
        x: gx,
        y: gy,
        wireStart: { x: originX, y: originY },
        wireEnd: { x: gx, y: gy + 46 },
      };
    });
  }, [selectedNodeAnchor, visibleGhosts]);

  const hasWires = ghostWires.length > 0;
  const hasPredictive = predictiveActive && selectedNodeAnchor !== null;

  if (!hasWires && !hasPredictive) return null;

  return (
    <>
      {/* World-space SVG & interactive overlay synced to React Flow viewport */}
      <div
        className="pointer-events-none absolute inset-0 overflow-hidden z-[6]"
        aria-label="Predictive Ghost Wires and Suggestions Layer"
      >
        <div
          style={{
            transform: `translate(${vpX}px, ${vpY}px) scale(${zoom})`,
            transformOrigin: '0 0',
            position: 'absolute',
            top: 0,
            left: 0,
          }}
        >
          {/* SVG layer for both proximity magnetic ghost wires and Tab suggestion ghost wires */}
          <svg
            style={{
              position: 'absolute',
              top: 0,
              left: 0,
              width: 1,
              height: 1,
              overflow: 'visible',
              pointerEvents: 'none',
            }}
          >
            {/* Proximity magnetic ghost wires */}
            {ghostWires.map((wire) => {
              const mx = wire.midpoint.x;
              const my = wire.midpoint.y;
              const halfSpan = Math.max(40, Math.min(180, wire.distance * 0.45));
              const x1 = mx - halfSpan;
              const y1 = my;
              const x2 = mx + halfSpan;
              const y2 = my;
              const d = `M ${x1} ${y1} C ${mx} ${y1}, ${mx} ${y2}, ${x2} ${y2}`;
              return (
                <g key={wire.id}>
                  <path
                    d={d}
                    fill="none"
                    stroke="var(--atax-theme-accent, #E4C27A)"
                    strokeOpacity={0.28}
                    strokeWidth={6}
                    strokeLinecap="round"
                  />
                  <path
                    d={d}
                    fill="none"
                    stroke="var(--atax-theme-accent, #E4C27A)"
                    strokeWidth={2}
                    strokeDasharray="6 6"
                    className="atax-ghost-wire"
                  />
                </g>
              );
            })}

            {/* Tab predictive suggestion ghost wires */}
            {placedGhosts.map(({ item, wireStart, wireEnd }) => {
              const cx = (wireStart.x + wireEnd.x) / 2;
              const d = `M ${wireStart.x} ${wireStart.y} C ${cx} ${wireStart.y}, ${cx} ${wireEnd.y}, ${wireEnd.x} ${wireEnd.y}`;
              const stroke = item.kind === 'workflow' ? '#A78BFA' : '#38BDF8';
              return (
                <g key={`wire-${item.id}`}>
                  <path
                    d={d}
                    fill="none"
                    stroke={stroke}
                    strokeOpacity={0.22}
                    strokeWidth={5}
                  />
                  <path
                    d={d}
                    fill="none"
                    stroke={stroke}
                    strokeWidth={2}
                    strokeDasharray="6 5"
                    className="atax-ghost-wire"
                  />
                </g>
              );
            })}
          </svg>

          {/* Midpoint Solidify buttons for proximity magnetic ghost wires */}
          {ghostWires.map((wire) => (
            <div
              key={`btn-${wire.id}`}
              style={{
                position: 'absolute',
                left: wire.midpoint.x,
                top: wire.midpoint.y,
                transform: 'translate(-50%, -50%)',
                pointerEvents: 'auto',
              }}
              onClick={(e) => e.stopPropagation()}
            >
              <button
                type="button"
                title={`Solidify ${wire.label} connection: ${wire.sourceTitle} -> ${wire.targetTitle}`}
                aria-label={`Solidify connection between ${wire.sourceTitle} and ${wire.targetTitle}`}
                onClick={() => onSolidifyGhostWire(wire)}
                className="group flex items-center gap-1 px-2 py-1 rounded-full border border-[var(--atax-theme-accent)] bg-[var(--atax-theme-canvas-panel)]/95 text-[var(--atax-theme-node-text)] shadow-lg hover:bg-[var(--atax-theme-accent)] hover:text-[#140D0B] transition-all cursor-pointer"
              >
                <span className="w-4 h-4 rounded-full bg-[var(--atax-theme-accent)]/25 group-hover:bg-[#140D0B]/20 flex items-center justify-center">
                  <Check className="w-3 h-3" />
                </span>
                <span className="font-mono text-[9px] font-bold uppercase tracking-wider whitespace-nowrap">
                  Solidify {wire.label}
                </span>
              </button>
            </div>
          ))}

          {/* Tab Predictive Ghost Suggestion Cards */}
          {placedGhosts.map(({ item, x, y }) => {
            const isWorkflow = item.kind === 'workflow';
            return (
              <div
                key={item.id}
                style={{
                  position: 'absolute',
                  left: x,
                  top: y,
                  width: 248,
                  pointerEvents: 'auto',
                }}
                onClick={(e) => e.stopPropagation()}
                className="atax-ghost-node rounded-sm border border-dashed p-2.5 shadow-xl backdrop-blur-md"
                data-testid={`ghost-suggestion-${item.slug}`}
              >
                <div className="flex items-center justify-between gap-1.5 mb-1">
                  <span
                    className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded-xs font-mono text-[9px] font-bold uppercase tracking-wider ${
                      isWorkflow
                        ? 'bg-violet-500/20 text-violet-200 border border-violet-400/40'
                        : 'bg-sky-500/20 text-sky-200 border border-sky-400/40'
                    }`}
                  >
                    {isWorkflow ? <Workflow className="w-2.5 h-2.5" /> : <Cpu className="w-2.5 h-2.5" />}
                    {isWorkflow ? 'Workflow' : 'Capability'}
                  </span>
                  <span className="font-mono text-[10px] font-bold text-[var(--atax-theme-accent)]">
                    {Math.round(item.score * 100)}% match
                  </span>
                </div>

                <div className="font-display text-xs font-bold text-[var(--atax-theme-node-text)] truncate">
                  {item.name}
                </div>
                <div className="font-mono text-[10px] text-[var(--atax-theme-text-muted)] line-clamp-2 mt-0.5">
                  {item.reason || item.description}
                </div>

                {item.matchedTags.length > 0 && (
                  <div className="flex flex-wrap gap-1 mt-1.5">
                    {item.matchedTags.slice(0, 3).map((tag) => {
                      const isFabric = item.fabricMatchedTags?.includes(tag);
                      return (
                        <span
                          key={tag}
                          className={`px-1 py-px rounded-xs font-mono text-[8px] uppercase ${
                            isFabric
                              ? 'bg-amber-500/25 text-amber-200 border border-amber-400/40'
                              : 'bg-white/10 text-[var(--atax-theme-node-muted)]'
                          }`}
                        >
                          #{tag}
                        </span>
                      );
                    })}
                  </div>
                )}

                <div className="mt-2 flex items-center justify-end">
                  <button
                    type="button"
                    onClick={() => onSolidifySuggestion(item)}
                    className="inline-flex items-center gap-1 px-2 py-1 rounded-xs bg-[var(--atax-theme-accent)] text-[#140D0B] font-mono text-[10px] font-bold uppercase tracking-wider hover:brightness-110 cursor-pointer"
                  >
                    <Check className="w-3 h-3" />
                    Solidify
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      </div>

      {/* Bottom-center HUD bar when Tab predictive mode is active */}
      {hasPredictive && (
        <div
          className="pointer-events-auto absolute bottom-4 left-1/2 -translate-x-1/2 z-30 flex items-center gap-2 px-3 py-1.5 rounded-sm border border-[var(--atax-theme-accent)]/60 bg-[var(--atax-theme-canvas-panel)]/95 shadow-2xl backdrop-blur-md"
          onClick={(e) => e.stopPropagation()}
        >
          <Sparkles className="w-3.5 h-3.5 text-[var(--atax-theme-accent)] shrink-0" />
          <span className="font-mono text-[10px] font-bold uppercase tracking-wider text-[var(--atax-theme-node-text)]">
            64D Semantic Suggestions ({suggestions.length})
          </span>
          {fabricDistortedTags > 0 && (
            <span className="px-1.5 py-0.5 rounded-xs bg-amber-500/15 border border-amber-400/30 font-mono text-[9px] text-amber-200">
              {fabricDistortedTags} fabric pins warped
            </span>
          )}
          {totalPages > 1 && (
            <div className="inline-flex items-center gap-1 border-l border-[var(--atax-theme-node-border)] pl-2">
              <button
                type="button"
                onClick={() => onCycleScenario(-1)}
                className="p-0.5 rounded-xs hover:bg-white/10 text-[var(--atax-theme-text-muted)] cursor-pointer"
                title="Previous suggestions (Shift+Tab)"
              >
                <ChevronLeft className="w-3.5 h-3.5" />
              </button>
              <span className="font-mono text-[10px] text-[var(--atax-theme-text-muted)]">
                {safePage + 1}/{totalPages}
              </span>
              <button
                type="button"
                onClick={() => onCycleScenario(1)}
                className="p-0.5 rounded-xs hover:bg-white/10 text-[var(--atax-theme-text-muted)] cursor-pointer"
                title="Next suggestions (Tab)"
              >
                <ChevronRight className="w-3.5 h-3.5" />
              </button>
            </div>
          )}
          {visibleGhosts.length > 0 && (
            <button
              type="button"
              onClick={() => onSolidifyAllSuggestions(visibleGhosts)}
              className="px-2 py-0.5 rounded-xs bg-[var(--atax-theme-accent)] text-[#140D0B] font-mono text-[10px] font-bold uppercase tracking-wider hover:brightness-110 cursor-pointer"
            >
              Solidify All ({visibleGhosts.length})
            </button>
          )}
          <button
            type="button"
            onClick={() => onTogglePredictive(false)}
            className="p-0.5 rounded-xs hover:bg-white/10 text-[var(--atax-theme-text-muted)] cursor-pointer"
            title="Dismiss (Esc)"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}
    </>
  );
});
