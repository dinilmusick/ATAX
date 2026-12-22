import React, { useId } from 'react';
import cosmicBg from '../assets/images/constellation_cosmic_bg_1797947505807.jpg';
import forestBg from '../assets/images/constellation_forest_bg_1797947507026.jpg';
import auroraBg from '../assets/images/constellation_aurora_bg_1797947507924.jpg';
import emberBg from '../assets/images/constellation_ember_bg_1797947507037.jpg';
import type {
  ConstellationNodeShape,
  ConstellationSkinId,
  ConstellationThemeSkin,
  ConstellationTonePalette,
} from '../utils/constellationThemes';
import type { ConstellationMotif, LeafVariant } from '../utils/constellationLayout';

export const CONSTELLATION_BACKDROPS: Record<ConstellationSkinId, string> = {
  cosmic: cosmicBg,
  forest: forestBg,
  aurora: auroraBg,
  ember: emberBg,
};

/** Subtle organic mossy clearing halo for the Forest Floor theme. */
export function ForestClearingHalo({
  cx,
  cy,
  rx,
  ry,
  motif,
}: {
  cx: number;
  cy: number;
  rx: number;
  ry: number;
  motif: ConstellationMotif;
}) {
  const uid = useId().replace(/[^a-zA-Z0-9_-]/g, '');
  const mossId = `moss-clear-${uid}`;
  return (
    <g transform={`translate(${cx}, ${cy})`} pointerEvents="none" aria-hidden="true">
      <defs>
        <radialGradient id={mossId} cx="50%" cy="50%" r="50%">
          <stop offset="0%" stopColor={motif === 'brain' ? '#3a4f2c' : '#2f4024'} stopOpacity="0.3" />
          <stop offset="68%" stopColor="#1e2918" stopOpacity="0.12" />
          <stop offset="100%" stopColor="#12180e" stopOpacity="0" />
        </radialGradient>
      </defs>
      <ellipse rx={rx * 1.24} ry={ry * 1.24} fill={`url(#${mossId})`} />
    </g>
  );
}

/**
 * Soft atmospheric radial aura marking a constellation/collection sector
 * without vector brain wireframes or connecting lines.
 */
export function GroupConstellationHalo({
  cx,
  cy,
  rx,
  ry,
  stroke,
  motif,
  skin,
  orbitalRings,
}: {
  cx: number;
  cy: number;
  rx: number;
  ry: number;
  stroke: string;
  glow: string;
  motif: ConstellationMotif;
  skin: ConstellationThemeSkin;
  orbitalRings?: Array<{
    id: string;
    r: number;
    dashArray: string;
    opacity: number;
    durationSec: number;
    direction: 'cw' | 'ccw';
    tiltDeg: number;
  }>;
}) {
  const uid = useId().replace(/[^a-zA-Z0-9_-]/g, '');
  const haloId = `halo-${uid}`;
  if (skin.skinId === 'forest') {
    return (
      <g>
        <g className="atax-halo-breathe">
          <ForestClearingHalo cx={cx} cy={cy} rx={rx} ry={ry} motif={motif} />
        </g>
        {orbitalRings?.map((ring) => (
          <g key={ring.id} transform={`translate(${cx}, ${cy})`} pointerEvents="none" aria-hidden="true">
            <circle
              r={ring.r}
              fill="none"
              stroke={stroke}
              strokeOpacity={ring.opacity * 0.55}
              strokeWidth="0.9"
              strokeDasharray={ring.dashArray}
              className={ring.direction === 'cw' ? 'atax-halo-orbit-cw' : 'atax-halo-orbit-ccw'}
              style={
                {
                  '--ring-dur': `${ring.durationSec}s`,
                  '--ring-tilt': `${ring.tiltDeg}deg`,
                } as React.CSSProperties
              }
            />
          </g>
        ))}
      </g>
    );
  }
  return (
    <g transform={`translate(${cx}, ${cy})`} pointerEvents="none" aria-hidden="true">
      <defs>
        <radialGradient id={haloId} cx="50%" cy="50%" r="50%">
          <stop offset="0%" stopColor={stroke} stopOpacity="0.22" />
          <stop offset="52%" stopColor={stroke} stopOpacity="0.085" />
          <stop offset="100%" stopColor={stroke} stopOpacity="0" />
        </radialGradient>
      </defs>
      <ellipse rx={rx * 1.28} ry={ry * 1.28} fill={`url(#${haloId})`} className="atax-halo-breathe" />
      {orbitalRings?.map((ring) => (
        <circle
          key={ring.id}
          r={ring.r}
          fill="none"
          stroke={stroke}
          strokeOpacity={ring.opacity}
          strokeWidth="0.95"
          strokeDasharray={ring.dashArray}
          className={ring.direction === 'cw' ? 'atax-halo-orbit-cw' : 'atax-halo-orbit-ccw'}
          style={
            {
              '--ring-dur': `${ring.durationSec}s`,
              '--ring-tilt': `${ring.tiltDeg}deg`,
            } as React.CSSProperties
          }
        />
      ))}
    </g>
  );
}

/**
 * Renders the lightweight themed silhouette behind each constellation menu item icon.
 * Continuous ambient glow pulsing is handled by a GPU-only opacity div behind the button
 * (avoiding expensive animated SVG filter repaints on older GPUs).
 */
export function ConstellationNodeFrame({
  shape,
  palette,
  leafVariant,
  leafColors,
  active,
  hovered,
  angleDeg,
}: {
  shape: ConstellationNodeShape;
  palette: ConstellationTonePalette;
  leafVariant: LeafVariant;
  leafColors: ConstellationThemeSkin['leafColors'];
  active: boolean;
  hovered: boolean;
  angleDeg: number;
}) {
  const highlighted = active || hovered;

  if (shape === 'leaf') {
    const leaf = leafColors[leafVariant];
    const stroke = highlighted ? '#fde68a' : leaf.stroke;
    const fillOpacity = highlighted ? 0.96 : 0.88;
    const paths: Record<LeafVariant, { body: string; veins: string }> = {
      maple: {
        body: 'M32 6 L37 20 L48 15 L44 26 L56 30 L45 36 L48 45 L36 42 L33 54 L31 54 L28 42 L16 45 L19 36 L8 30 L20 26 L16 15 L27 20 Z',
        veins: 'M32 54 L32 18 M32 34 L18 30 M32 34 L46 30 M32 28 L22 20 M32 28 L42 20',
      },
      oak: {
        body: 'M32 6 C38 8 40 16 46 18 C52 20 50 28 46 32 C50 36 48 44 40 46 C38 50 35 53 32 55 C29 53 26 50 24 46 C16 44 14 36 18 32 C14 28 12 20 18 18 C24 16 26 8 32 6 Z',
        veins: 'M32 55 L32 14 M32 38 L22 33 M32 38 L42 33 M32 26 L23 21 M32 26 L41 21',
      },
      ginkgo: {
        body: 'M32 53 C28 42 12 36 9 22 C16 14 25 11 32 19 C39 11 48 14 55 22 C52 36 36 42 32 53 Z',
        veins: 'M32 51 L20 22 M32 51 L26 20 M32 51 L32 22 M32 51 L38 20 M32 51 L44 22',
      },
      birch: {
        body: 'M32 6 C46 18 52 32 45 45 C41 51 36 53 32 55 C28 53 23 51 19 45 C12 32 18 18 32 6 Z',
        veins: 'M32 55 L32 13 M32 40 L21 33 M32 40 L43 33 M32 28 L23 22 M32 28 L41 22',
      },
    };
    const chosen = paths[leafVariant];
    return (
      <svg
        viewBox="0 0 64 64"
        className="w-full h-full overflow-visible"
        style={{
          transform: `rotate(${highlighted ? 0 : angleDeg}deg)`,
          transition: 'transform 180ms cubic-bezier(0.16, 1, 0.3, 1)',
        }}
        aria-hidden="true"
      >
        <path
          d={chosen.body}
          fill={leaf.fill}
          fillOpacity={fillOpacity}
          stroke={stroke}
          strokeWidth={highlighted ? 2.1 : 1.4}
          strokeLinejoin="round"
        />
        <path
          d={chosen.veins}
          fill="none"
          stroke={leaf.vein}
          strokeOpacity={highlighted ? 0.55 : 0.32}
          strokeWidth="1"
          strokeLinecap="round"
        />
      </svg>
    );
  }

  if (shape === 'crystal') {
    return (
      <svg
        viewBox="0 0 64 64"
        className="w-full h-full overflow-visible"
        aria-hidden="true"
      >
        <polygon
          points="32,4 54,18 58,38 42,58 22,58 6,38 10,18"
          fill={palette.nodeFill}
          fillOpacity="0.92"
          stroke={highlighted ? '#f0fdff' : palette.nodeBorder}
          strokeWidth={highlighted ? 2.2 : 1.5}
        />
        <polygon
          points="32,10 49,21 52,36 39,52 25,52 12,36 15,21"
          fill="none"
          stroke={palette.stroke}
          strokeOpacity={highlighted ? 0.72 : 0.35}
          strokeWidth="1"
        />
      </svg>
    );
  }

  if (shape === 'hex-rune') {
    return (
      <svg
        viewBox="0 0 64 64"
        className="w-full h-full overflow-visible"
        aria-hidden="true"
      >
        <polygon
          points="20,6 44,6 58,20 58,44 44,58 20,58 6,44 6,20"
          fill={palette.nodeFill}
          fillOpacity="0.94"
          stroke={highlighted ? '#fff1db' : palette.nodeBorder}
          strokeWidth={highlighted ? 2.2 : 1.5}
        />
        <polygon
          points="23,12 41,12 52,23 52,41 41,52 23,52 12,41 12,23"
          fill="none"
          stroke={palette.stroke}
          strokeOpacity={highlighted ? 0.68 : 0.32}
          strokeWidth="1"
        />
      </svg>
    );
  }

  return (
    <svg
      viewBox="0 0 64 64"
      className="w-full h-full overflow-visible"
      aria-hidden="true"
    >
      <circle
        cx="32"
        cy="32"
        r="27"
        fill={palette.glow}
        fillOpacity={highlighted ? 0.34 : 0.16}
      />
      <path
        d="M32 6 C36 6 39 9.5 42.5 11 C46 12.5 50 11 52.5 13.5 C55 16 53.5 20 55 23.5 C56.5 27 60 30 60 32 C60 34 56.5 37 55 40.5 C53.5 44 55 48 52.5 50.5 C50 53 46 51.5 42.5 53 C39 54.5 36 58 32 58 C28 58 25 54.5 21.5 53 C18 51.5 14 53 11.5 50.5 C9 48 10.5 44 9 40.5 C7.5 37 4 34 4 32 C4 30 7.5 27 9 23.5 C10.5 20 9 16 11.5 13.5 C14 11 18 12.5 21.5 11 C25 9.5 28 6 32 6 Z"
        fill={palette.nodeFill}
        fillOpacity="0.94"
        stroke={highlighted ? '#eefaff' : palette.nodeBorder}
        strokeWidth={highlighted ? 2.2 : 1.7}
      />
      <circle
        cx="32"
        cy="32"
        r="20.5"
        fill="none"
        stroke={palette.stroke}
        strokeOpacity={highlighted ? 0.65 : 0.30}
        strokeWidth="1"
      />
      {highlighted && (
        <path
          d="M52 5 L53.3 9.5 L57.8 10.8 L53.3 12.1 L52 16.6 L50.7 12.1 L46.2 10.8 L50.7 9.5 Z"
          fill="#f0faff"
          fillOpacity="0.95"
        />
      )}
    </svg>
  );
}
