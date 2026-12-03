import React from 'react';
import { useATAXTheme } from '../theme/ATAXTheme';
import {
  getSpriteIconPack,
  getSpriteRenderSpec,
  type IconSemanticState,
  type SpriteRoleKey,
} from '../utils/spriteIcons';

export interface SpriteIconProps {
  packId?: string | null;
  fallbackRole?: SpriteRoleKey;
  state?: IconSemanticState;
  size?: number;
  className?: string;
  label?: string;
}

export const SpriteIcon = React.memo(function SpriteIcon({
  packId,
  fallbackRole = 'agent_task',
  state = 'idle',
  size = 44,
  className = '',
  label,
}: SpriteIconProps) {
  const { theme } = useATAXTheme();
  const themePackId = theme.spriteIcons[fallbackRole];
  const defaultPackId = getSpriteIconPack(undefined, fallbackRole).id;
  const effectivePackId = packId && packId !== defaultPackId ? packId : themePackId || packId;
  const pack = getSpriteIconPack(effectivePackId, fallbackRole);\n  const themedSheetUrl = theme.assetUrls?.[\`icon:${fallbackRole}\`] || theme.assetUrls?.[\`icon:${pack.id}\`] || pack.sheetUrl;
  const spec = getSpriteRenderSpec(pack, state, size);
  const rowOffsetPx = spec.row === 0 ? '0px' : `-${spec.row * spec.sizePx}px`;

  const style = {
    '--sprite-size': `${spec.sizePx}px`,
    '--sprite-cols': String(spec.cols),
    '--sprite-rows': String(spec.rows),
    '--sprite-y': rowOffsetPx,
    '--sprite-duration': `${spec.durationMs}ms`,
    backgroundImage: `url(${pack.sheetUrl})`,
  } as React.CSSProperties;

  return (
    <span
      role={label ? 'img' : undefined}
      aria-label={label || undefined}
      aria-hidden={label ? undefined : true}
      data-sprite-icon={pack.id}
      data-sprite-state={spec.state}
      data-sprite-row={spec.row}
      data-sprite-cols={spec.cols}
      data-sprite-animated={spec.animated ? 'true' : 'false'}
      style={style}
      className={`atax-sprite-icon ${
        pack.pixelated ? 'atax-sprite-icon--pixel' : ''
      } ${spec.animated ? 'atax-sprite-icon--animated' : ''} ${className}`.trim()}
    />
  );
});
