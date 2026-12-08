import React, { useMemo } from 'react';

export interface OrbitingTagGlobesProps {
  tags?: ReadonlyArray<string>;
  tagAnglesRad?: Readonly<Record<string, number>>;
  animationSeed?: number;
  accentColor?: string;
  radiusX?: number;
  radiusY?: number;
  maxGlobes?: number;
  compact?: boolean;
}

function hashTagSlug(slug: string, seed: number): number {
  let h = (seed | 0) ^ 2166136261;
  for (let i = 0; i < slug.length; i += 1) {
    h ^= slug.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  return h >>> 0;
}

function normalizeAngleRad(rad: number): number {
  const twoPi = Math.PI * 2;
  let a = rad % twoPi;
  if (a < 0) a += twoPi;
  return a;
}

/**
 * Computes evenly separated static pin angles around a node perimeter, honoring
 * each tag's true radial angle toward its distorted 64D semantic fabric anchor when available.
 */
function resolveDeclusteredAngles(
  tags: string[],
  tagAnglesRad: Readonly<Record<string, number>> | undefined,
  baseSeed: number,
): number[] {
  const count = tags.length;
  if (count === 0) return [];
  const startAngle = ((hashTagSlug('seed-offset', baseSeed) % 360) * Math.PI) / 180;
  const rawAngles = tags.map((tag, idx) => {
    const key = tag.toLowerCase();
    const explicit = tagAnglesRad?.[key] ?? tagAnglesRad?.[tag];
    if (typeof explicit === 'number' && Number.isFinite(explicit)) {
      return normalizeAngleRad(explicit);
    }
    return normalizeAngleRad(startAngle + (idx * Math.PI * 2) / count);
  });

  if (count === 1) return rawAngles;

  // Enforce >= 0.58 rad (~33 deg) separation along the ring without losing relative order
  const minSep = Math.min(0.58, (Math.PI * 2) / (count + 0.5));
  const indexed = rawAngles.map((angle, idx) => ({ idx, angle })).sort((a, b) => a.angle - b.angle);
  for (let pass = 0; pass < 3; pass += 1) {
    for (let i = 0; i < count; i += 1) {
      const nextIdx = (i + 1) % count;
      const cur = indexed[i].angle;
      const nxt = indexed[nextIdx].angle;
      const diff = nextIdx === 0 ? nxt + Math.PI * 2 - cur : nxt - cur;
      if (diff < minSep) {
        const push = (minSep - diff) * 0.5;
        indexed[i].angle = normalizeAngleRad(cur - push);
        indexed[nextIdx].angle = normalizeAngleRad(nxt + push);
      }
    }
    indexed.sort((a, b) => a.angle - b.angle);
  }

  const resolved = new Array<number>(count);
  for (const item of indexed) {
    resolved[item.idx] = item.angle;
  }
  return resolved;
}

/**
 * Renders tags on Vision, Goal, and Sticky Note nodes as static glowing pin globes
 * anchored to the distorted 64D semantic fabric surrounding the node.
 * Tag words remain hidden until the mouse hovers (or focuses) a pin globe.
 */
export const SemanticTagPinGlobes = React.memo(function SemanticTagPinGlobes({
  tags,
  tagAnglesRad,
  animationSeed = 1337,
  accentColor = 'var(--atax-theme-accent)',
  radiusX = 152,
  radiusY = 86,
  maxGlobes = 8,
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

  const baseSeed =
    Number.isFinite(Number(animationSeed)) && Number(animationSeed) > 0
      ? Number(animationSeed)
      : 1337;

  const angles = useMemo(
    () => resolveDeclusteredAngles(cleanTags, tagAnglesRad, baseSeed),
    [cleanTags, tagAnglesRad, baseSeed],
  );

  if (cleanTags.length === 0) return null;

  const rxBase = compact ? Math.max(124, radiusX) : Math.max(172, radiusX);
  const ryBase = compact ? Math.max(92, radiusY) : Math.max(92, radiusY);

  return (
    <div
      aria-label="Semantic fabric tag pins"
      data-orbit-seed={baseSeed}
      className="pointer-events-none absolute inset-0 overflow-visible z-30"
    >
      {cleanTags.map((tag, idx) => {
        const theta = angles[idx] ?? 0;
        const c = Math.cos(theta);
        const s = Math.sin(theta);
        const norm = Math.pow(
          Math.pow(Math.abs(c) / rxBase, 6) + Math.pow(Math.abs(s) / ryBase, 6),
          1 / 6,
        );
        const r = norm > 1e-6 ? 1 / norm : rxBase;
        const px = Math.round(c * r);
        const py = Math.round(s * r);
        // Tether points from globe inward back toward node center
        const inwardDeg = Math.round((Math.atan2(-py, -px) * 180) / Math.PI);
        const tetherLen = compact ? 14 : 18;
        const shortLabel = tag.length > 18 ? `${tag.slice(0, 17)}…` : tag;

        const style = {
          '--pin-x': `${px}px`,
          '--pin-y': `${py}px`,
          '--pin-tether-deg': `${inwardDeg}deg`,
          '--pin-tether-len': `${tetherLen}px`,
          '--pin-accent': accentColor,
        } as React.CSSProperties;

        return (
          <span
            key={`${tag}-${idx}`}
            tabIndex={0}
            role="img"
            aria-label={`Tag pin: #${tag}`}
            data-orbit-tag={tag}
            data-pin-tag={tag}
            data-pin-angle-deg={Math.round((theta * 180) / Math.PI)}
            style={style}
            className="atax-tag-pin nodrag nopan"
          >
            <span className="atax-tag-pin__tether" aria-hidden="true" />
            <span className="atax-tag-pin__globe" aria-hidden="true" />
            <span className="atax-tag-pin__label" data-pin-label={tag}>
              #{shortLabel}
            </span>
          </span>
        );
      })}
    </div>
  );
});

export const OrbitingTagGlobes = SemanticTagPinGlobes;
