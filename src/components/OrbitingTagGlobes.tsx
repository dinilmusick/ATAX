import React, { useMemo } from 'react';

export interface OrbitingTagGlobesProps {
  tags?: ReadonlyArray<string>;
  animationSeed?: number;
  accentColor?: string;
  radiusX?: number;
  radiusY?: number;
  maxGlobes?: number;
  compact?: boolean;
}

function hashSeed(seed: number, salt: number): number {
  let x = ((seed | 0) ^ (salt * 2654435761)) >>> 0;
  x = Math.imul(x ^ (x >>> 16), 0x45d9f3b) >>> 0;
  x = (x ^ (x >>> 16)) >>> 0;
  return x;
}

/**
 * Renders tags on Vision, Goal, and Sticky Note nodes as miniature glowing
 * globes orbiting around the node. Every node uses its backend-persisted
 * `animationSeed` so orbital phases and speeds are uniquely offset per node.
 */
export const OrbitingTagGlobes = React.memo(function OrbitingTagGlobes({
  tags,
  animationSeed = 1337,
  accentColor = 'var(--atax-theme-accent)',
  radiusX = 152,
  radiusY = 86,
  maxGlobes = 6,
  compact = false,
}: OrbitingTagGlobesProps) {
  const cleanTags = useMemo(() => {
    if (!Array.isArray(tags) || tags.length === 0) return [];
    const seen = new Set<string>();
    const out: string[] = [];
    for (const raw of tags) {
      const slug = String(raw || '').trim();
      if (!slug || seen.has(slug.toLowerCase())) continue;
      seen.add(slug.toLowerCase());
      out.push(slug);
      if (out.length >= maxGlobes) break;
    }
    return out;
  }, [tags, maxGlobes]);

  if (cleanTags.length === 0) return null;

  const baseSeed = Number.isFinite(Number(animationSeed)) && Number(animationSeed) > 0
    ? Number(animationSeed)
    : 1337;
  const baseDurationSec = 15 + (hashSeed(baseSeed, 1) % 900) / 100; // 15.0s .. 24.0s
  const startPhaseFrac = (hashSeed(baseSeed, 2) % 1000) / 1000;
  const direction = hashSeed(baseSeed, 3) % 2 === 0 ? 1 : -1;

  return (
    <div
      aria-label="Orbiting semantic tag globes"
      data-orbit-seed={baseSeed}
      className="pointer-events-none absolute inset-0 overflow-visible z-20"
    >
      {cleanTags.map((tag, idx) => {
        const slotFrac = (startPhaseFrac + idx / cleanTags.length) % 1;
        const durationSec = Number((baseDurationSec + (idx % 2 === 0 ? 0 : 1.6)).toFixed(2));
        const delaySec = Number((-slotFrac * durationSec).toFixed(2));
        const rx = radiusX + (idx % 2 === 0 ? 0 : 10);
        const ry = radiusY + (idx % 2 === 0 ? 0 : 8);
        const shortLabel = tag.length > 14 ? `${tag.slice(0, 13)}…` : tag;

        const style = {
          '--orbit-rx': `${rx}px`,
          '--orbit-ry': `${ry}px`,
          '--orbit-duration': `${durationSec}s`,
          '--orbit-delay': `${delaySec}s`,
          '--orbit-dir': direction === 1 ? 'normal' : 'reverse',
          '--orbit-accent': accentColor,
        } as React.CSSProperties;

        return (
          <div
            key={`${tag}-${idx}`}
            style={style}
            className="atax-orbit-carrier"
          >
            <span
              title={`Tag pin: #${tag}`}
              data-orbit-tag={tag}
              className={`atax-orbit-globe ${compact ? 'atax-orbit-globe--compact' : ''}`}
            >
              <span className="atax-orbit-globe__dot" aria-hidden="true" />
              <span className="atax-orbit-globe__label">{shortLabel}</span>
            </span>
          </div>
        );
      })}
    </div>
  );
});
