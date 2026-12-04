import React from 'react';
import { RotateCcw, Sparkles } from 'lucide-react';
import {
  SPRITE_ICON_PACKS,
  getSpriteIconPack,
  type IconSemanticState,
  type SpriteRoleKey,
} from '../utils/spriteIcons';
import { SpriteIcon } from './SpriteIcon';
import { Button } from './ui/Button';

interface SpriteIconPickerProps {
  selectedIconId: string;
  defaultIconId?: string;
  onSelect: (iconId: string) => void;
  onReset?: () => void;
  hasOverride?: boolean;
  fallbackRole?: SpriteRoleKey;
  tone?: 'light' | 'dark';
  title?: string;
  compact?: boolean;
}

const PREVIEW_STATES: Array<{ state: IconSemanticState; label: string }> = [
  { state: 'idle', label: 'Idle' },
  { state: 'active', label: 'Active' },
  { state: 'finished', label: 'Done' },
  { state: 'blocked', label: 'Blocked' },
];

export function SpriteIconPicker({
  selectedIconId,
  defaultIconId,
  onSelect,
  onReset,
  hasOverride = false,
  fallbackRole = 'agent_task',
  tone = 'light',
  title = 'Sprite Icon',
  compact = false,
}: SpriteIconPickerProps) {
  const activePack = getSpriteIconPack(selectedIconId, fallbackRole);
  const isLight = tone === 'light';

  const headingCls = isLight ? 'text-[#6B5A4E]' : 'text-[#B9AA9D]';
  const resetCls = isLight
    ? 'text-[#C83214] hover:bg-[#D2D8CA]'
    : 'text-[#DF6B3B] hover:bg-[#2C1E19]';
  const previewWrapCls = isLight
    ? 'bg-[#D2D8CA]/80 border-[#B6BEAE]'
    : 'bg-[#120C0A] border-[#3B2A23]';
  const tileBaseCls = isLight
    ? 'bg-[#EEF1EA] border-[#9DA594] hover:border-[#C83214]'
    : 'bg-[#211613] border-[#433129] hover:border-[#DF6B3B]';
  const tileActiveCls = isLight
    ? 'bg-[#FFF7ED] border-[#C83214] ring-2 ring-[#C83214]'
    : 'bg-[#2E1B15] border-[#DF6B3B] ring-1 ring-[#DF6B3B]';
  const labelCls = isLight ? 'text-[#2C221D]' : 'text-[#F2EBE1]';
  const subCls = isLight ? 'text-[#6B5A4E]' : 'text-[#A99688]';

  return (
    <div className="space-y-2" data-testid="sprite-icon-picker">
      <div className="flex items-center justify-between gap-2">
        <span className={`inline-flex items-center gap-1.5 font-mono text-[10px] font-semibold uppercase tracking-wider ${headingCls}`}>
          <Sparkles className="w-3.5 h-3.5 text-[#DF6B3B]" aria-hidden="true" />
          <span>{title}</span>
          <span className={`font-normal normal-case ${subCls}`}>· {activePack.label}</span>
        </span>
        {(hasOverride || (defaultIconId && activePack.id !== defaultIconId)) && onReset && (
          <Button
            variant="ghost"
            size="iconXs"
            aria-label="Reset icon to default"
            title="Reset icon to default"
            onClick={onReset}
            className={resetCls}
          >
            <RotateCcw className="w-3.5 h-3.5" />
          </Button>
        )}
      </div>

      {/* 4-state live preview: shows Idle, Active (animated sprite sheet), Finished, and Blocked */}
      <div className={`grid grid-cols-4 gap-1 p-1.5 rounded-xs border ${previewWrapCls}`}>
        {PREVIEW_STATES.map((entry) => (
          <div
            key={entry.state}
            className="flex flex-col items-center justify-center py-0.5 gap-0.5 text-center"
          >
            <SpriteIcon
              packId={activePack.id}
              state={entry.state}
              size={compact ? 24 : 28}
            />
            <span className={`font-mono text-[8px] uppercase tracking-tight ${subCls}`}>
              {entry.label}
            </span>
          </div>
        ))}
      </div>

      {/* Starter icon pack grid */}
      <div
        role="listbox"
        aria-label={title}
        className={`grid ${compact ? 'grid-cols-7' : 'grid-cols-5'} gap-1.5`}
      >
        {SPRITE_ICON_PACKS.map((pack) => {
          const isSelected = activePack.id === pack.id;
          return (
            <Button
              key={pack.id}
              variant={isSelected ? 'softAccent' : 'secondary'}
              size="none"
              themeSurface={false}
              role="option"
              aria-selected={isSelected}
              aria-label={`Set icon to ${pack.label}`}
              title={`${pack.label} (${pack.cols} active frames)`}
              data-sprite-option={pack.id}
              onClick={() => onSelect(pack.id)}
              className={`flex-col gap-0.5 p-1 rounded-xs ${
                isSelected ? tileActiveCls : tileBaseCls
              }`}
            >
              <SpriteIcon packId={pack.id} state="idle" size={compact ? 22 : 26} />
              {!compact && (
                <span className={`font-mono text-[8px] leading-none truncate w-full text-center ${labelCls}`}>
                  {pack.label.split(' ')[0]}
                </span>
              )}
            </Button>
          );
        })}
      </div>
    </div>
  );
}
