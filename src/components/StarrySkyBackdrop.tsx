import React, { useMemo, useState } from 'react';
import { useATAXTheme } from '../theme/ATAXTheme';
import {
  CAMERA_LAYER_DEPTHS,
  computeBackdropOverscan,
  computePaginatedConstellationLayout,
  computeParallaxLayerTransform,
  type CameraPointerOffset,
} from '../utils/constellationCamera';
import {
  resolveConstellationThemeSkin,
  type ConstellationThemeSkin,
} from '../utils/constellationThemes';
import { CONSTELLATION_BACKDROPS } from './ConstellationArtwork';

export interface StarrySkyBackdropProps {
  width: number;
  height: number;
  pointerOffset?: CameraPointerOffset;
  /** Subtle extra dim factor (0-0.6) used when focusing on clock/canvas readability. */
  dimOpacity?: number;
  /** Optional override skin for previewing; defaults to the active ATAX theme skin. */
  skinOverride?: ConstellationThemeSkin;
  /** Seed identifier so stars stay crisp and consistent across resizes. */
  seedId?: string;
}

/**
 * Shared full-bleed starry sky backdrop reused directly from the Constellations Menu.
 * Reuses the exact CONSTELLATION_BACKDROPS artwork, parallax star layers, breathing
 * nebulae, and shooting stars without duplicating or generating new visual assets.
 */
export function StarrySkyBackdrop({
  width,
  height,
  pointerOffset = { x: 0, y: 0 },
  dimOpacity = 0.08,
  skinOverride,
  seedId = 'master-screensaver',
}: StarrySkyBackdropProps) {
  const { themeId, mode } = useATAXTheme();
  const [backdropFailed, setBackdropFailed] = useState(false);

  const skin = useMemo(
    () => skinOverride ?? resolveConstellationThemeSkin(themeId, mode),
    [skinOverride, themeId, mode],
  );

  const backdropUrl = CONSTELLATION_BACKDROPS[skin.skinId];
  const safeWidth = Math.max(760, Math.round(width || 1440));
  const safeHeight = Math.max(480, Math.round(height || 900));

  const skyLayout = useMemo(
    () =>
      computePaginatedConstellationLayout(
        [
          {
            id: seedId,
            label: 'Master Sky',
            items: [{ id: 'north-star', label: 'ATAX' }],
          },
        ],
        { width: safeWidth, height: safeHeight, fullScreen: true },
      ),
    [seedId, safeWidth, safeHeight],
  );

  const backdropOverscan = useMemo(
    () => computeBackdropOverscan(1, safeWidth, CAMERA_LAYER_DEPTHS.backdrop.pan),
    [safeWidth],
  );

  const backdropTransform = computeParallaxLayerTransform(0, 1, safeWidth, CAMERA_LAYER_DEPTHS.backdrop, pointerOffset);
  const farStarsTransform = computeParallaxLayerTransform(0, 1, safeWidth, CAMERA_LAYER_DEPTHS.farStars, pointerOffset);
  const nebulaTransform = computeParallaxLayerTransform(0, 1, safeWidth, CAMERA_LAYER_DEPTHS.nebulaClouds, pointerOffset);
  const midStarsTransform = computeParallaxLayerTransform(0, 1, safeWidth, CAMERA_LAYER_DEPTHS.midStars, pointerOffset);
  const nearStarsTransform = computeParallaxLayerTransform(0, 1, safeWidth, CAMERA_LAYER_DEPTHS.nearStars, pointerOffset);

  const getTonePalette = (tone: 'primary' | 'secondary' | 'accent') =>
    tone === 'secondary' ? skin.secondary : tone === 'accent' ? skin.accent : skin.primary;

  return (
    <div
      aria-hidden="true"
      data-testid="master-starry-backdrop"
      data-constellation-skin={skin.skinId}
      className="pointer-events-none absolute inset-0 overflow-hidden select-none"
      style={{ background: skin.backdropFallbackCss }}
    >
      {/* DEPTH LAYER 0: Constellation backdrop image */}
      <div
        data-parallax-layer="backdrop"
        className="atax-camera-pan pointer-events-none absolute inset-0 origin-center"
        style={{ transform: backdropTransform.cssTransform }}
      >
        {!backdropFailed && backdropUrl && (
          <img
            src={backdropUrl}
            alt=""
            referrerPolicy="no-referrer"
            onError={() => setBackdropFailed(true)}
            className="absolute max-w-none select-none object-cover object-center transition-opacity duration-300"
            style={{
              left: `${backdropOverscan.leftPx}px`,
              top: `${backdropOverscan.topPx}px`,
              width: `${backdropOverscan.widthPx}px`,
              height: `${safeHeight + backdropOverscan.heightExtraPx}px`,
              opacity: mode === 'light' ? 0.28 : skin.skinId === 'forest' ? 0.88 : 0.94,
              filter:
                mode === 'light'
                  ? 'saturate(0.75) brightness(1.42)'
                  : skin.skinId === 'forest'
                    ? 'brightness(0.8) contrast(1.06)'
                    : 'brightness(0.82) saturate(1.08) contrast(1.05)',
            }}
          />
        )}
      </div>

      {/* Measured contrast vignette scrim */}
      <div
        className="pointer-events-none absolute inset-0 z-[1]"
        style={{
          background:
            mode === 'light'
              ? `radial-gradient(ellipse 92% 86% at 50% 45%, rgba(255,255,255,${0.12 + dimOpacity * 0.4}) 0%, rgba(226,232,240,0.45) 100%)`
              : skin.skinId === 'forest'
                ? `radial-gradient(ellipse 90% 82% at 50% 44%, rgba(6,11,6,${0.14 + dimOpacity}) 0%, rgba(4,8,4,${0.62 + dimOpacity * 0.4}) 100%)`
                : `radial-gradient(ellipse 90% 82% at 50% 44%, rgba(5,10,24,${0.14 + dimOpacity}) 0%, rgba(2,5,14,${0.66 + dimOpacity * 0.4}) 100%)`,
        }}
      />

      {/* DEPTH LAYER 1: Far twinkling stars (slowest left-to-right drift) */}
      <div
        data-parallax-layer="far-stars"
        className="atax-camera-pan pointer-events-none absolute inset-0 z-[2] origin-center overflow-hidden"
        style={{ transform: farStarsTransform.cssTransform }}
      >
        <div
          data-star-stream="far"
          className="atax-star-stream absolute inset-y-0 left-0 flex h-full"
          style={{ width: `${safeWidth * 2}px`, '--stream-dur': '140s' } as React.CSSProperties}
        >
          {[0, 1].map((copyIdx) => (
            <div key={`far-copy-${copyIdx}`} className="relative h-full shrink-0" style={{ width: `${safeWidth}px` }}>
              {skyLayout.farStars.map((star) => {
                const size = Math.max(2, Math.round(star.r * 2.2 * 10) / 10);
                return (
                  <span
                    key={`${star.id}-${copyIdx}`}
                    data-star-layer="far"
                    className="atax-star-twinkle-soft absolute rounded-full"
                    style={
                      {
                        left: `${star.x}px`,
                        top: `${star.y}px`,
                        width: `${size}px`,
                        height: `${size}px`,
                        marginLeft: `${-size / 2}px`,
                        marginTop: `${-size / 2}px`,
                        backgroundColor: skin.ambientStarColor,
                        boxShadow: `0 0 ${size * 1.4}px ${skin.ambientStarColor}44`,
                        '--star-dur': `${Math.max(4, star.twinkleDurationSec * 1.3)}s`,
                        '--star-delay': `${star.twinkleDelaySec}s`,
                        '--star-min-opacity': '0.08',
                        '--star-max-opacity': `${Math.min(0.45, Math.max(0.2, star.brightness * 0.65))}`,
                      } as React.CSSProperties
                    }
                  />
                );
              })}
            </div>
          ))}
        </div>
      </div>

      {/* DEPTH LAYER 2: Breathing nebula clouds */}
      <div
        data-parallax-layer="nebula-clouds"
        className="atax-camera-pan pointer-events-none absolute inset-0 z-[3] origin-center"
        style={{ transform: nebulaTransform.cssTransform }}
      >
        {skyLayout.nebulaClouds.map((cloud) => {
          const palette = getTonePalette(cloud.tone);
          return (
            <div
              key={cloud.id}
              className="atax-nebula-cloud absolute rounded-full"
              style={
                {
                  left: `${cloud.x - cloud.rx}px`,
                  top: `${cloud.y - cloud.ry}px`,
                  width: `${cloud.rx * 2}px`,
                  height: `${cloud.ry * 2}px`,
                  background: `radial-gradient(ellipse at center, ${palette.glow} 0%, ${palette.stroke}1e 42%, rgba(0,0,0,0) 72%)`,
                  '--nebula-base-opacity': `${mode === 'light' ? cloud.opacity * 0.48 : cloud.opacity * 0.85}`,
                  '--nebula-drift-dur': `${cloud.driftDurationSec}s`,
                  '--nebula-drift-delay': `${cloud.driftDelaySec}s`,
                  '--nebula-pulse-dur': `${cloud.pulseDurationSec}s`,
                  '--nebula-pulse-delay': `${cloud.pulseDelaySec}s`,
                } as React.CSSProperties
              }
            />
          );
        })}
      </div>

      {/* DEPTH LAYER 3: Subtle soft mid stars (medium left-to-right drift) */}
      <div
        data-parallax-layer="mid-stars"
        className="atax-camera-pan pointer-events-none absolute inset-0 z-[4] origin-center overflow-hidden"
        style={{ transform: midStarsTransform.cssTransform }}
      >
        <div
          data-star-stream="mid"
          className="atax-star-stream absolute inset-y-0 left-0 flex h-full"
          style={{ width: `${safeWidth * 2}px`, '--stream-dur': '92s' } as React.CSSProperties}
        >
          {[0, 1].map((copyIdx) => (
            <div key={`mid-copy-${copyIdx}`} className="relative h-full shrink-0" style={{ width: `${safeWidth}px` }}>
              {skyLayout.midStars.map((star) => {
                const size = Math.max(1.5, Math.min(3.2, Math.round(star.r * 1.6 * 10) / 10));
                const isForest = skin.skinId === 'forest';
                return (
                  <span
                    key={`${star.id}-${copyIdx}`}
                    data-star-layer="mid"
                    className={`${isForest ? 'atax-spore-drift' : 'atax-star-twinkle-soft'} absolute rounded-full`}
                    style={
                      {
                        left: `${star.x}px`,
                        top: `${star.y}px`,
                        width: `${size}px`,
                        height: `${size}px`,
                        marginLeft: `${-size / 2}px`,
                        marginTop: `${-size / 2}px`,
                        backgroundColor: skin.ambientStarColor,
                        boxShadow: `0 0 ${size * 1.8}px ${skin.ambientStarColor}55`,
                        '--star-dur': `${Math.max(4, star.twinkleDurationSec * 1.3)}s`,
                        '--star-delay': `${star.twinkleDelaySec}s`,
                        '--drift-dur': `${star.driftDurationSec}s`,
                        '--drift-delay': `${star.driftDelaySec}s`,
                        '--drift-x': `${star.driftAmpPx}px`,
                        '--star-min-opacity': isForest ? '0.1' : '0.08',
                        '--star-max-opacity': isForest ? '0.52' : '0.48',
                      } as React.CSSProperties
                    }
                  />
                );
              })}
            </div>
          ))}
        </div>
      </div>

      {/* DEPTH LAYER 4: Subtle near stars / forest spores (fastest left-to-right drift) */}
      <div
        data-parallax-layer="near-stars"
        className="atax-camera-pan pointer-events-none absolute inset-0 z-[5] origin-center overflow-hidden"
        style={{ transform: nearStarsTransform.cssTransform }}
      >
        <div
          data-star-stream="near"
          className="atax-star-stream absolute inset-y-0 left-0 flex h-full"
          style={{ width: `${safeWidth * 2}px`, '--stream-dur': '58s' } as React.CSSProperties}
        >
          {[0, 1].map((copyIdx) => (
            <div key={`near-copy-${copyIdx}`} className="relative h-full shrink-0" style={{ width: `${safeWidth}px` }}>
              {skyLayout.nearStars.map((star) => {
                const size = Math.max(1.8, Math.min(3.6, Math.round(star.r * 1.65 * 10) / 10));
                const isForest = skin.skinId === 'forest';
                return (
                  <span
                    key={`${star.id}-${copyIdx}`}
                    data-star-layer="near"
                    className={`${isForest ? 'atax-spore-drift' : 'atax-star-twinkle-soft'} absolute rounded-full`}
                    style={
                      {
                        left: `${star.x}px`,
                        top: `${star.y}px`,
                        width: `${size}px`,
                        height: `${size}px`,
                        marginLeft: `${-size / 2}px`,
                        marginTop: `${-size / 2}px`,
                        backgroundColor: skin.ambientStarColor,
                        boxShadow: `0 0 ${size * 2.2}px ${skin.ambientStarColor}44`,
                        '--star-dur': `${Math.max(4.5, star.twinkleDurationSec * 1.4)}s`,
                        '--star-delay': `${star.twinkleDelaySec}s`,
                        '--drift-dur': `${star.driftDurationSec}s`,
                        '--drift-delay': `${star.driftDelaySec}s`,
                        '--drift-x': `${star.driftAmpPx}px`,
                        '--star-min-opacity': '0.1',
                        '--star-max-opacity': '0.55',
                      } as React.CSSProperties
                    }
                  />
                );
              })}
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
