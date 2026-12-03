import React from 'react';
import { Palette, RotateCcw, X } from 'lucide-react';
import type {
  NodeColorPreferences,
  NodeIconPreferences,
  NodeTypeKey,
} from '../types/substrate';
import { DEFAULT_NODE_BODY_COLORS, NODE_COLOR_PRESETS } from '../utils/graphAnnotations';
import { resolveNodeSpriteIconId } from '../utils/spriteIcons';
import { SpriteIconPicker } from './SpriteIconPicker';

interface GraphAppearancePopoverProps {
  open: boolean;
  onClose: () => void;
  nodeTypes: Array<{ key: NodeTypeKey; label: string }>;
  colorPrefs: NodeColorPreferences;
  onChangeTypeColor: (nodeType: NodeTypeKey, color: string) => void;
  onResetColors: () => void;
  iconPrefs?: NodeIconPreferences;
  onChangeTypeIcon?: (nodeType: NodeTypeKey, iconId: string) => void;
  onResetIcons?: () => void;
  showDeadlineLegend?: boolean;
}

const DEADLINE_LEGEND: Array<{ color: string; label: string; rule: string }> = [
  { color: '#22C55E', label: 'Green', rule: '> 50% allotted time left' },
  { color: '#EAB308', label: 'Yellow', rule: '25% – 50% time left' },
  { color: '#F97316', label: 'Orange', rule: '5% – 25% time left' },
  { color: '#EF4444', label: 'Red', rule: '≤ 5% time left or overdue' },
];

export function GraphAppearancePopover({
  open,
  onClose,
  nodeTypes,
  colorPrefs,
  onChangeTypeColor,
  onResetColors,
  iconPrefs,
  onChangeTypeIcon,
  onResetIcons,
  showDeadlineLegend = true,
}: GraphAppearancePopoverProps) {
  if (!open) return null;

  return (
    <div
      role="dialog"
      aria-label="Node colors, sprite icons, and deadline highlights"
      className="absolute top-16 right-4 z-40 w-80 max-h-[calc(100vh-140px)] overflow-y-auto bg-[var(--atax-theme-canvas-panel)] border border-[var(--atax-theme-node-border)] shadow-2xl rounded-sm text-[var(--atax-theme-node-text)] p-4 space-y-4"
    >
      <div className="flex items-center justify-between gap-2 border-b border-[var(--atax-theme-node-border)] pb-2.5">
        <div className="inline-flex items-center gap-2 font-mono text-xs font-bold uppercase tracking-wider text-[#DFE4D8]">
          <Palette className="w-3.5 h-3.5 text-[var(--atax-theme-accent)]" />
          <span>Node Appearance</span>
        </div>
        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={() => {
              onResetColors();
              onResetIcons?.();
            }}
            title="Reset default node colors & icons"
            aria-label="Reset default node colors and icons"
            className="p-1 text-[var(--atax-theme-text-muted)] hover:text-[var(--atax-theme-node-text)] hover:bg-[var(--atax-theme-canvas-panel-strong)] rounded-xs cursor-pointer"
          >
            <RotateCcw className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close appearance panel"
            className="p-1 text-[var(--atax-theme-text-muted)] hover:text-[var(--atax-theme-node-text)] hover:bg-[var(--atax-theme-canvas-panel-strong)] rounded-xs cursor-pointer"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      {/* Per Node-Type Custom Body Colors & Starter Sprite Icons */}
      <div className="space-y-3">
        <div className="font-mono text-[10px] uppercase tracking-wider text-[var(--atax-theme-text-muted)]">
          Body Color &amp; Sprite Icon by Type
        </div>
        {nodeTypes.map(({ key, label }) => {
          const current = colorPrefs.byType[key] || DEFAULT_NODE_BODY_COLORS[key];
          const currentIcon = resolveNodeSpriteIconId(iconPrefs, key);
          return (
            <div key={key} className="space-y-2 pb-2 border-b border-[#2E201B] last:border-b-0">
              <div className="flex items-center justify-between gap-2">
                <span className="font-mono text-xs font-semibold text-[var(--atax-theme-text)]">{label}</span>
                <label className="inline-flex items-center gap-2 cursor-pointer">
                  <span className="font-mono text-[10px] text-[var(--atax-theme-text-muted)] uppercase">{current}</span>
                  <input
                    type="color"
                    aria-label={`${label} body color`}
                    value={current}
                    onChange={(e) => onChangeTypeColor(key, e.target.value)}
                    className="w-6 h-5 bg-transparent border border-[var(--atax-theme-node-border)] rounded-xs cursor-pointer p-0"
                  />
                </label>
              </div>
              <div className="flex flex-wrap items-center gap-1.5">
                {NODE_COLOR_PRESETS.map((preset) => (
                  <button
                    key={`${key}-${preset.color}`}
                    type="button"
                    aria-label={`Set ${label} color to ${preset.label}`}
                    title={preset.label}
                    onClick={() => onChangeTypeColor(key, preset.color)}
                    className={`w-4 h-4 rounded-xs border transition-transform cursor-pointer ${
                      current.toLowerCase() === preset.color.toLowerCase()
                        ? 'border-[var(--atax-theme-node-text)] scale-110 ring-1 ring-[var(--atax-theme-node-text)]'
                        : 'border-white/25 hover:scale-105'
                    }`}
                    style={{ backgroundColor: preset.color }}
                  />
                ))}
              </div>
              {iconPrefs && onChangeTypeIcon && (
                <SpriteIconPicker
                  selectedIconId={currentIcon}
                  fallbackRole={key}
                  onSelect={(iconId) => onChangeTypeIcon(key, iconId)}
                  tone="dark"
                  title={`${label} Icon`}
                  compact
                />
              )}
            </div>
          );
        })}
      </div>

      {/* Deadline Highlight Color Legend */}
      {showDeadlineLegend && (
        <div className="pt-3 border-t border-[var(--atax-theme-node-border)] space-y-2">
          <div className="font-mono text-[10px] uppercase tracking-wider text-[var(--atax-theme-text-muted)]">
            Deadline Highlight Border
          </div>
          <div className="space-y-1.5">
            {DEADLINE_LEGEND.map((item) => (
              <div
                key={item.label}
                className="flex items-center justify-between gap-2 font-mono text-[11px]"
              >
                <span className="inline-flex items-center gap-2 text-[var(--atax-theme-text)]">
                  <span
                    aria-hidden="true"
                    className="w-3 h-3 rounded-xs border border-white/30 shrink-0"
                    style={{ backgroundColor: item.color }}
                  />
                  <span className="font-semibold">{item.label}</span>
                </span>
                <span className="text-[var(--atax-theme-text-muted)] text-[10px]">{item.rule}</span>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
