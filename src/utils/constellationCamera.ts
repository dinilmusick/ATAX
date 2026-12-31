import {
  MIN_CONSTELLATION_NODE_SPACING_PX,
  computeConstellationLayout,
  enforceMinNodeSpacing,
  hashConstellationSeed,
  leafAngleForId,
  leafVariantForId,
  type ConstellationLayoutGroupInput,
  type ConstellationMotif,
  type ConstellationTone,
  type LeafVariant,
  type ShootingStarSpec,
} from './constellationLayout';

export const MIN_CAMERA_ZOOM = 0.68;
export const MAX_CAMERA_ZOOM = 1.85;
export const DEFAULT_CAMERA_ZOOM = 1.0;
export const CAMERA_ZOOM_STEP = 0.16;

export interface LayerDepthSpec {
  pan: number;
  zoom: number;
  pointer: number;
}

export const CAMERA_LAYER_DEPTHS = {
  backdrop: { pan: 0.055, zoom: 0.14, pointer: 5 },
  farStars: { pan: 0.14, zoom: 0.28, pointer: 8 },
  nebulaClouds: { pan: 0.22, zoom: 0.42, pointer: 12 },
  midStars: { pan: 0.30, zoom: 0.56, pointer: 16 },
  nearStars: { pan: 0.44, zoom: 0.72, pointer: 22 },
  stage: { pan: 1.0, zoom: 1.0, pointer: 0 },
} as const satisfies Record<string, LayerDepthSpec>;

export interface CameraPointerOffset {
  x: number;
  y: number;
}

export interface ParallaxLayerTransform {
  translateX: number;
  translateY: number;
  scale: number;
  cssTransform: string;
}

export interface CameraNavigationState {
  activeIndex: number;
  totalPages: number;
  hasPrev: boolean;
  hasNext: boolean;
  prevIndex: number | null;
  nextIndex: number | null;
}

export type StarAnimVariant = 'soft' | 'sparkle' | 'pulse';

export interface DepthStarPoint {
  id: string;
  layer: 'far' | 'mid' | 'near';
  /** Virtual coordinate in [0..virtualWidth, 0..height]. */
  x: number;
  y: number;
  r: number;
  brightness: number;
  twinkleDurationSec: number;
  twinkleDelaySec: number;
  animVariant: StarAnimVariant;
  tier: 'dust' | 'mid' | 'bright';
  driftAmpPx: number;
  driftDurationSec: number;
  driftDelaySec: number;
}

export interface NebulaCloudSpec {
  id: string;
  x: number;
  y: number;
  rx: number;
  ry: number;
  tone: ConstellationTone;
  opacity: number;
  driftDurationSec: number;
  driftDelaySec: number;
  pulseDurationSec: number;
  pulseDelaySec: number;
}

export interface OrbitalRingSpec {
  id: string;
  r: number;
  dashArray: string;
  opacity: number;
  durationSec: number;
  direction: 'cw' | 'ccw';
  tiltDeg: number;
}

export interface PaginatedStarNode {
  id: string;
  groupId: string;
  label: string;
  x: number;
  y: number;
  index: number;
  totalInGroup: number;
  angleDeg: number;
  leafVariant: LeafVariant;
  scale: number;
  wobbleDurationSec: number;
  wobbleDelaySec: number;
  glowDurationSec: number;
  glowDelaySec: number;
  ringDurationSec: number;
  ringDelaySec: number;
  orbitDurationSec: number;
  orbitDelaySec: number;
  orbitRadiusPx: number;
  spinDurationSec: number;
  spinDelaySec: number;
  spinDirection: 'cw' | 'ccw';
}

export interface PaginatedConstellationPage {
  index: number;
  id: string;
  label: string;
  subtitle?: string;
  description?: string;
  motif: ConstellationMotif;
  tone: ConstellationTone;
  cx: number;
  cy: number;
  rx: number;
  ry: number;
  showAddSlot: boolean;
  addX: number;
  addY: number;
  nodes: PaginatedStarNode[];
  orbitalRings: OrbitalRingSpec[];
  localDust: DepthStarPoint[];
}

export interface PaginatedConstellationLayout {
  pageWidth: number;
  pageHeight: number;
  totalPages: number;
  pages: PaginatedConstellationPage[];
  farStars: DepthStarPoint[];
  midStars: DepthStarPoint[];
  nearStars: DepthStarPoint[];
  nebulaClouds: NebulaCloudSpec[];
  shootingStars: ShootingStarSpec[];
}

function seededUnit(seed: number, step: number): number {
  const mixed = Math.imul(seed ^ (step * 0x9e3779b1), 0x85ebca6b) >>> 0;
  return (mixed % 10000) / 10000;
}

export function clampZoom(zoom: number): number {
  if (!Number.isFinite(zoom)) return DEFAULT_CAMERA_ZOOM;
  return Math.round(Math.max(MIN_CAMERA_ZOOM, Math.min(MAX_CAMERA_ZOOM, zoom)) * 1000) / 1000;
}

export function stepZoom(currentZoom: number, direction: 1 | -1, step = CAMERA_ZOOM_STEP): number {
  return clampZoom(currentZoom + direction * step);
}

/**
 * Selector matching overlays, dialogs, forms, and explicitly scrollable regions
 * drawn over the constellations menu. Wheel events originating inside any of these
 * must stay local to the overlay and never zoom the underlying constellation canvas.
 */
export const CONSTELLATION_WHEEL_IGNORE_SELECTOR = [
  '[data-constellation-detail-overlay]',
  '[data-constellation-overlay]',
  '[role="dialog"]',
  '[role="tooltip"]',
  '[role="listbox"]',
  '[role="menu"]',
  '[data-allow-scroll="true"]',
  'textarea',
  'input',
  'select',
  'option',
  'form',
  '.react-flow',
].join(', ');

export interface WheelTargetLike {
  closest?: (selector: string) => unknown;
  parentElement?: WheelTargetLike | null;
}

/**
 * Returns true if a native wheel event target lies inside an overlay, dialog,
 * form control, or nested scrollable container that should consume the wheel
 * event instead of zooming the constellation camera underneath.
 */
export function shouldIgnoreConstellationWheel(
  target: EventTarget | WheelTargetLike | null | undefined,
  boundaryEl?: EventTarget | null,
): boolean {
  if (!target || typeof target !== 'object') return false;
  const candidate = target as WheelTargetLike;
  if (typeof candidate.closest === 'function') {
    if (candidate.closest(CONSTELLATION_WHEEL_IGNORE_SELECTOR)) {
      return true;
    }
  }
  // Walk ancestors up to the stage boundary to detect any dynamically scrollable panel
  if (typeof window !== 'undefined' && typeof Element !== 'undefined' && target instanceof Element) {
    let curr: Element | null = target;
    while (curr && curr !== boundaryEl) {
      if (curr.matches?.(CONSTELLATION_WHEEL_IGNORE_SELECTOR)) {
        return true;
      }
      if (curr instanceof HTMLElement && curr.scrollHeight > curr.clientHeight + 2) {
        const overflowY = window.getComputedStyle(curr).overflowY;
        if (overflowY === 'auto' || overflowY === 'scroll') {
          return true;
        }
      }
      curr = curr.parentElement;
    }
  }
  return false;
}

export function computeNavigationState(
  rawIndex: number,
  totalPages: number,
): CameraNavigationState {
  if (totalPages <= 0) {
    return {
      activeIndex: 0,
      totalPages: 0,
      hasPrev: false,
      hasNext: false,
      prevIndex: null,
      nextIndex: null,
    };
  }
  const activeIndex = Math.max(0, Math.min(totalPages - 1, Math.round(rawIndex)));
  const hasPrev = activeIndex > 0;
  const hasNext = activeIndex < totalPages - 1;
  return {
    activeIndex,
    totalPages,
    hasPrev,
    hasNext,
    prevIndex: hasPrev ? activeIndex - 1 : null,
    nextIndex: hasNext ? activeIndex + 1 : null,
  };
}

/**
 * Computes GPU-composited translate3d + scale transform for a parallax depth layer
 * responding simultaneously to horizontal camera panning, zoom level, and subtle pointer tilt.
 */
export function computeParallaxLayerTransform(
  cameraPagePosition: number,
  zoom: number,
  pageWidth: number,
  depth: LayerDepthSpec,
  pointerOffset: CameraPointerOffset = { x: 0, y: 0 },
): ParallaxLayerTransform {
  const clampedPointerX = Math.max(-1, Math.min(1, pointerOffset.x));
  const clampedPointerY = Math.max(-1, Math.min(1, pointerOffset.y));
  const safeZoom = clampZoom(zoom);
  const translateX =
    Math.round((-cameraPagePosition * pageWidth * depth.pan - clampedPointerX * depth.pointer) * 10) / 10;
  const translateY = Math.round((-clampedPointerY * depth.pointer * 0.65) * 10) / 10;
  const scale = Math.round((1 + (safeZoom - 1) * depth.zoom) * 1000) / 1000;
  return {
    translateX,
    translateY,
    scale,
    cssTransform: `translate3d(${translateX}px, ${translateY}px, 0) scale(${scale})`,
  };
}

/**
 * Calculates required overscan margin so the backdrop image never reveals seams
 * while panning across all constellation pages or zooming out to MIN_CAMERA_ZOOM.
 */
export function computeBackdropOverscan(
  totalPages: number,
  pageWidth: number,
  depthPan: number,
  depthZoom = CAMERA_LAYER_DEPTHS.backdrop.zoom,
  pointerMarginPx = CAMERA_LAYER_DEPTHS.backdrop.pointer + 18,
): { leftPx: number; topPx: number; widthPx: number; heightExtraPx: number } {
  const maxPanTravel = Math.max(0, totalPages - 1) * pageWidth * depthPan;
  const minBackdropScale = 1 + (MIN_CAMERA_ZOOM - 1) * depthZoom;
  const zoomPadX = Math.ceil(((1 - minBackdropScale) / Math.max(0.25, minBackdropScale)) * pageWidth * 0.6 + 24);
  const zoomPadY = Math.ceil(((1 - minBackdropScale) / Math.max(0.25, minBackdropScale)) * 320 + 36);
  const leftPad = Math.ceil(pointerMarginPx + zoomPadX);
  const rightPad = Math.ceil(maxPanTravel + pointerMarginPx + zoomPadX);
  const topPad = Math.ceil(pointerMarginPx + zoomPadY);
  return {
    leftPx: -leftPad,
    topPx: -topPad,
    widthPx: pageWidth + leftPad + rightPad,
    heightExtraPx: topPad * 2,
  };
}

/**
 * Converts a node's page-space coordinate into zoomed screen coordinates inside the
 * clipped card viewport, allowing hover cards to stay crisp, unscaled, and inside bounds.
 */
export function computeZoomedNodeViewportPoint(
  nodeX: number,
  nodeY: number,
  pageWidth: number,
  pageHeight: number,
  zoom: number,
  originRatioY = 0.46,
): { x: number; y: number } {
  const safeZoom = clampZoom(zoom);
  const originX = pageWidth * 0.5;
  const originY = pageHeight * originRatioY;
  return {
    x: originX + (nodeX - originX) * safeZoom,
    y: originY + (nodeY - originY) * safeZoom,
  };
}

export interface CameraFocusPan {
  x: number;
  y: number;
}

/**
 * Computes the translation offset (px in stage coordinates) needed to move the given
 * node to the center of the constellation viewport when clicked.
 */
export function computeFocusPanToCenterNode(
  node: { x: number; y: number },
  pageWidth: number,
  pageHeight: number,
  zoom = DEFAULT_CAMERA_ZOOM,
  originRatioY = 0.5,
): CameraFocusPan {
  const safeZoom = clampZoom(zoom);
  const targetX = pageWidth * 0.5;
  const targetY = pageHeight * originRatioY;
  return {
    x: Math.round((targetX - node.x) * safeZoom * 10) / 10,
    y: Math.round((targetY - node.y) * safeZoom * 10) / 10,
  };
}

/**
 * Computes the translation offset (px in stage coordinates) needed to shift the given
 * node to the left side of the viewport so an overlay details window can open cleanly
 * beside it on the right.
 */
export function computeFocusPanToLeftNode(
  node: { x: number; y: number },
  pageWidth: number,
  pageHeight: number,
  zoom = DEFAULT_CAMERA_ZOOM,
  options?: { leftRatio?: number; minLeftPx?: number; maxLeftPx?: number; targetYRatio?: number },
): CameraFocusPan {
  const safeZoom = clampZoom(zoom);
  const isNarrow = pageWidth < 640;
  const leftRatio = options?.leftRatio ?? (isNarrow ? 0.5 : 0.22);
  const minLeftPx = options?.minLeftPx ?? (isNarrow ? Math.min(pageWidth * 0.5, 48) : 140);
  const maxLeftPx = options?.maxLeftPx ?? (isNarrow ? Math.max(48, pageWidth - 48) : 290);
  const targetX = isNarrow
    ? pageWidth * 0.5
    : Math.max(minLeftPx, Math.min(maxLeftPx, pageWidth * leftRatio));
  const targetY = pageHeight * (options?.targetYRatio ?? (isNarrow ? 0.24 : 0.5));
  return {
    x: Math.round((targetX - node.x) * safeZoom * 10) / 10,
    y: Math.round((targetY - node.y) * safeZoom * 10) / 10,
  };
}

/**
 * Wraps arrow-key selection cycling cleanly through nodes on the current page.
 */
export function cycleNodeIndex(currentIndex: number, total: number, delta: 1 | -1): number {
  if (total <= 0) return -1;
  if (currentIndex < 0 || currentIndex >= total) {
    return delta >= 0 ? 0 : total - 1;
  }
  return (currentIndex + delta + total) % total;
}

/**
 * Accumulates wheel delta so a single mouse-wheel flick smoothly pans one constellation
 * page at a time without runaway jumping or requiring horizontal trackpad gestures.
 */
export function accumulateScrollPan(
  accumulated: number,
  deltaX: number,
  deltaY: number,
  threshold = 44,
): { step: -1 | 0 | 1; remainder: number } {
  const dominant = Math.abs(deltaX) > Math.abs(deltaY) * 1.1 ? deltaX : deltaY;
  if (Math.abs(dominant) < 1) {
    return { step: 0, remainder: accumulated };
  }
  const next = accumulated + dominant;
  if (next >= threshold) {
    return { step: 1, remainder: 0 };
  }
  if (next <= -threshold) {
    return { step: -1, remainder: 0 };
  }
  return { step: 0, remainder: next };
}

function buildDepthStars(
  layer: 'far' | 'mid' | 'near',
  virtualWidth: number,
  height: number,
  seed: number,
  count: number,
): DepthStarPoint[] {
  const stars: DepthStarPoint[] = [];
  const variants: StarAnimVariant[] = ['soft', 'sparkle', 'pulse'];
  for (let i = 0; i < count; i += 1) {
    const s = seed ^ (layer === 'far' ? 0x101 : layer === 'mid' ? 0x202 : 0x303);
    // Distribute evenly across full panoramic width with deterministic jitter so no page looks sparse.
    const bandWidth = Math.max(200, virtualWidth - 36) / Math.max(1, count);
    const rawX = 18 + (i + seededUnit(s, i * 11 + 1)) * bandWidth;
    const x = Math.max(16, Math.min(virtualWidth - 16, rawX));
    const y = 16 + seededUnit(s, i * 11 + 2) * Math.max(200, height - 32);
    const tierRoll = seededUnit(s, i * 11 + 3);
    const tier: DepthStarPoint['tier'] =
      layer === 'far'
        ? tierRoll > 0.78
          ? 'mid'
          : 'dust'
        : layer === 'mid'
          ? tierRoll > 0.72
            ? 'bright'
            : tierRoll > 0.34
              ? 'mid'
              : 'dust'
          : tierRoll > 0.44
            ? 'bright'
            : 'mid';

    const r =
      layer === 'far'
        ? tier === 'mid'
          ? 1.5 + seededUnit(s, i * 11 + 4) * 0.7
          : 0.9 + seededUnit(s, i * 11 + 4) * 0.5
        : layer === 'mid'
          ? tier === 'bright'
            ? 2.2 + seededUnit(s, i * 11 + 4) * 0.9
            : tier === 'mid'
              ? 1.5 + seededUnit(s, i * 11 + 4) * 0.7
              : 1.0 + seededUnit(s, i * 11 + 4) * 0.5
          : tier === 'bright'
            ? 2.8 + seededUnit(s, i * 11 + 4) * 1.1
            : 1.8 + seededUnit(s, i * 11 + 4) * 0.8;

    const brightness =
      layer === 'far'
        ? 0.55 + seededUnit(s, i * 11 + 5) * 0.4
        : layer === 'mid'
          ? 0.68 + seededUnit(s, i * 11 + 5) * 0.3
          : 0.80 + seededUnit(s, i * 11 + 5) * 0.2;

    const twinkleDurationSec =
      layer === 'far'
        ? 1.8 + seededUnit(s, i * 11 + 6) * 3.1
        : layer === 'mid'
          ? 1.6 + seededUnit(s, i * 11 + 6) * 2.8
          : 1.5 + seededUnit(s, i * 11 + 6) * 2.6;

    const animVariant = variants[Math.floor(seededUnit(s, i * 13 + 7) * variants.length) % variants.length];

    stars.push({
      id: `${layer}-star-${i}`,
      layer,
      x: Math.round(x),
      y: Math.round(y),
      r: Math.round(r * 10) / 10,
      brightness: Math.round(brightness * 100) / 100,
      twinkleDurationSec: Math.round(twinkleDurationSec * 10) / 10,
      twinkleDelaySec: -Math.round(seededUnit(s, i * 11 + 7) * 65) / 10,
      animVariant,
      tier,
      driftAmpPx: layer === 'near' ? 6 + Math.round(seededUnit(s, i * 11 + 8) * 7) : layer === 'mid' ? 3 : 1,
      driftDurationSec: Math.round((7.5 + seededUnit(s, i * 11 + 9) * 7) * 10) / 10,
      driftDelaySec: -Math.round(seededUnit(s, i * 11 + 10) * 120) / 10,
    });
  }
  return stars;
}

/**
 * Computes a card-based paginated constellation layout where every constellation group
 * occupies its own dedicated viewport page (e.g., Working Brains on page 0, Long-Term
 * Brains on page 1), surrounded by multi-layer parallax starfields, nebula clouds,
 * subtle rotating orbital rings, and shooting stars.
 */
export function computePaginatedConstellationLayout(
  groups: ConstellationLayoutGroupInput[],
  options?: { width?: number; height?: number; compact?: boolean; fullScreen?: boolean },
): PaginatedConstellationLayout {
  const pageWidth = Math.max(280, Math.round(options?.width ?? 1280));
  const isMobile = pageWidth < 640;
  const isCompactViewport = pageWidth < 900;
  const nonEmpty = groups.filter((g) => g.items.length > 0 || g.hasAddSlot);
  const maxItems = nonEmpty.reduce((acc, g) => Math.max(acc, g.items.length), 1);

  const pageHeight = options?.height
    ? Math.max(320, Math.round(options.height))
    : options?.compact
      ? Math.max(340, Math.min(460, 340 + Math.ceil(Math.sqrt(maxItems)) * 22))
      : Math.max(380, Math.min(600, 380 + Math.ceil(Math.sqrt(maxItems)) * 34));

  const pages: PaginatedConstellationPage[] = nonEmpty.map((group, index) => {
    const tone: ConstellationTone =
      group.tone ?? (index % 3 === 1 ? 'secondary' : index % 3 === 2 ? 'accent' : 'primary');
    const motif: ConstellationMotif = group.motif ?? 'cluster';
    const seed = hashConstellationSeed(`page:${group.id}:${index}`);

    // Delegate equilibrium force layout to existing solver for a single centered page.
    const singleLayout = computeConstellationLayout(
      [
        {
          id: group.id,
          label: group.label,
          subtitle: group.subtitle,
          description: group.description,
          motif,
          tone,
          hasAddSlot: group.hasAddSlot,
          items: group.items,
        },
      ],
      { width: Math.max(960, pageWidth) },
    );
    const positioned = singleLayout.groups[0];
    const sourceNodes = positioned?.nodes ?? [];

    // Re-center horizontally/vertically onto the exact card page viewport.
    const sidePad = isMobile
      ? Math.max(44, Math.min(68, Math.round(pageWidth * 0.14)))
      : isCompactViewport
        ? 80
        : 108;
    const topSafePad = options?.fullScreen ? (isMobile ? 96 : 150) : isMobile ? 76 : 92;
    const bottomSafePad = options?.fullScreen ? (isMobile ? 128 : 156) : isMobile ? 116 : 134;
    const cx = Math.round(pageWidth * 0.5);
    const cy = Math.round(
      options?.fullScreen
        ? topSafePad + Math.max(80, pageHeight - topSafePad - bottomSafePad) * 0.5
        : pageHeight * 0.45,
    );
    const maxRx = Math.max(56, Math.round((pageWidth - sidePad * 2) * 0.48));
    const rx = isMobile
      ? maxRx
      : Math.round(
          Math.min(pageWidth * 0.36, Math.max(195, Math.sqrt(Math.max(1, group.items.length)) * 140)),
        );
    const availH = Math.max(120, pageHeight - topSafePad - bottomSafePad);
    const ry = isMobile
      ? Math.max(56, Math.round(availH * 0.42))
      : Math.round(
          Math.min(
            availH * 0.44,
            Math.max(106, Math.sqrt(Math.max(1, group.items.length)) * 68),
          ),
        );

    const oldCx = positioned?.cx ?? cx;
    const oldCy = positioned?.cy ?? cy;
    const oldRx = Math.max(1, positioned?.rx ?? rx);
    const oldRy = Math.max(1, positioned?.ry ?? ry);

    const rawNodes: PaginatedStarNode[] = sourceNodes.map((n, idx) => {
      const nSeed = hashConstellationSeed(`${group.id}:${n.id}:motion`);
      const relX = (n.x - oldCx) / oldRx;
      const relY = (n.y - oldCy) / oldRy;
      const clampedX = Math.max(sidePad, Math.min(pageWidth - sidePad, cx + relX * rx));
      const clampedY = Math.max(topSafePad, Math.min(Math.max(topSafePad, pageHeight - bottomSafePad), cy + relY * ry));
      return {
        ...n,
        index: idx,
        x: Math.round(clampedX * 10) / 10,
        y: Math.round(clampedY * 10) / 10,
        angleDeg: leafAngleForId(n.id),
        leafVariant: leafVariantForId(n.id),
        wobbleDurationSec: Math.round((6.6 + seededUnit(nSeed, 1) * 4.4) * 10) / 10,
        wobbleDelaySec: -Math.round(seededUnit(nSeed, 2) * 100) / 10,
        glowDurationSec: Math.round((2.4 + seededUnit(nSeed, 3) * 2.2) * 10) / 10,
        glowDelaySec: -Math.round(seededUnit(nSeed, 4) * 60) / 10,
        ringDurationSec: Math.round((3.4 + seededUnit(nSeed, 5) * 2.8) * 10) / 10,
        ringDelaySec: -Math.round(seededUnit(nSeed, 6) * 70) / 10,
        orbitDurationSec: Math.round((8.5 + seededUnit(nSeed, 7) * 6.5) * 10) / 10,
        orbitDelaySec: -Math.round(seededUnit(nSeed, 8) * 120) / 10,
        orbitRadiusPx: Math.round((3.5 + seededUnit(nSeed, 9) * 4.0) * 10) / 10,
        spinDurationSec: Math.round((15 + seededUnit(nSeed, 10) * 14) * 10) / 10,
        spinDelaySec: -Math.round(seededUnit(nSeed, 11) * 180) / 10,
        spinDirection: seededUnit(nSeed, 12) >= 0.5 ? 'cw' : 'ccw',
      };
    });

    // Hard spacing constraint applied AFTER rescaling & clamping onto the page viewport.
    const effectiveMinSpacing = isMobile
      ? Math.max(64, Math.min(92, Math.round(pageWidth * 0.22)))
      : Math.max(
          96,
          rawNodes.length > 14 ? 104 : MIN_CONSTELLATION_NODE_SPACING_PX,
        );
    const nodes: PaginatedStarNode[] = enforceMinNodeSpacing(rawNodes, effectiveMinSpacing, {
      minX: sidePad,
      maxX: Math.max(sidePad, pageWidth - sidePad),
      minY: topSafePad,
      maxY: Math.max(topSafePad, pageHeight - bottomSafePad),
    });

    const addOffsetX =
      nodes.length === 0
        ? 0
        : nodes.length === 1
          ? Math.min(148, pageWidth * 0.18)
          : Math.min(pageWidth * 0.28, rx * 0.88 + (isMobile ? 24 : 46));
    const addSidePad = Math.min(120, sidePad + 8);
    const addX = Math.round(Math.max(addSidePad, Math.min(pageWidth - addSidePad, cx + addOffsetX)));
    const addY = Math.round(
      Math.max(topSafePad + 16, Math.min(Math.max(topSafePad + 16, pageHeight - bottomSafePad), nodes.length <= 1 ? cy + 28 : cy + ry * 0.48)),
    );

    const ringScale = isMobile ? Math.max(0.48, Math.min(0.9, pageWidth / 640)) : 1;
    const orbitalRings: OrbitalRingSpec[] = [
      {
        id: `${group.id}-ring-inner`,
        r: Math.round(Math.max(64, Math.min(rx, ry) * 0.88) * ringScale),
        dashArray: '4 10',
        opacity: 0.26,
        durationSec: 42,
        direction: 'cw',
        tiltDeg: 0,
      },
      {
        id: `${group.id}-ring-mid`,
        r: Math.round(Math.max(108, Math.max(rx * 0.82, ry * 1.18)) * ringScale),
        dashArray: '14 12 2 12',
        opacity: 0.19,
        durationSec: 68,
        direction: 'ccw',
        tiltDeg: 18,
      },
      {
        id: `${group.id}-ring-outer`,
        r: Math.round(Math.max(148, rx * 1.04) * ringScale),
        dashArray: '2 16',
        opacity: 0.2,
        durationSec: 92,
        direction: 'cw',
        tiltDeg: -12,
      },
    ];

    const localDust = buildDepthStars('mid', pageWidth, pageHeight, seed ^ 0x55aa, 16).map((d) => ({
      ...d,
      id: `${group.id}-${d.id}`,
    }));

    return {
      index,
      id: group.id,
      label: group.label,
      subtitle: group.subtitle,
      description: group.description,
      motif,
      tone,
      cx,
      cy,
      rx,
      ry,
      showAddSlot: Boolean(group.hasAddSlot),
      addX,
      addY,
      nodes,
      orbitalRings,
      localDust,
    };
  });

  const totalPages = pages.length;
  const maxIndex = Math.max(0, totalPages - 1);
  const rootSeed = hashConstellationSeed(nonEmpty.map((g) => `${g.id}:${g.items.length}`).join('|') || 'empty');

  const farWidth = Math.ceil(pageWidth + maxIndex * pageWidth * CAMERA_LAYER_DEPTHS.farStars.pan + 120);
  const midWidth = Math.ceil(pageWidth + maxIndex * pageWidth * CAMERA_LAYER_DEPTHS.midStars.pan + 160);
  const nearWidth = Math.ceil(pageWidth + maxIndex * pageWidth * CAMERA_LAYER_DEPTHS.nearStars.pan + 200);
  const cloudWidth = Math.ceil(pageWidth + maxIndex * pageWidth * CAMERA_LAYER_DEPTHS.nebulaClouds.pan + 240);

  const farStars = buildDepthStars('far', farWidth, pageHeight, rootSeed, Math.min(104, 52 + totalPages * 14));
  const midStars = buildDepthStars('mid', midWidth, pageHeight, rootSeed ^ 0x7711, Math.min(78, 36 + totalPages * 12));
  const nearStars = buildDepthStars('near', nearWidth, pageHeight, rootSeed ^ 0x9933, Math.min(40, 18 + totalPages * 6));

  const nebulaClouds: NebulaCloudSpec[] = [];
  const cloudCount = Math.max(5, totalPages * 2 + 3);
  const tones: ConstellationTone[] = ['primary', 'secondary', 'accent'];
  for (let i = 0; i < cloudCount; i += 1) {
    const x = Math.round(((i + 0.4) / cloudCount) * cloudWidth + (seededUnit(rootSeed, i * 9 + 1) - 0.5) * 140);
    const y = Math.round(pageHeight * (0.24 + seededUnit(rootSeed, i * 9 + 2) * 0.48));
    nebulaClouds.push({
      id: `nebula-${i}`,
      x,
      y,
      rx: Math.round(200 + seededUnit(rootSeed, i * 9 + 3) * 180),
      ry: Math.round(125 + seededUnit(rootSeed, i * 9 + 4) * 120),
      tone: tones[i % tones.length],
      opacity: Math.round((0.18 + seededUnit(rootSeed, i * 9 + 5) * 0.16) * 100) / 100,
      driftDurationSec: Math.round((12 + seededUnit(rootSeed, i * 9 + 6) * 9) * 10) / 10,
      driftDelaySec: -Math.round(seededUnit(rootSeed, i * 9 + 7) * 140) / 10,
      pulseDurationSec: Math.round((4.8 + seededUnit(rootSeed, i * 9 + 8) * 3.8) * 10) / 10,
      pulseDelaySec: -Math.round(seededUnit(rootSeed, i * 9 + 9) * 80) / 10,
    });
  }

  const shootingStars: ShootingStarSpec[] = [
    { id: 'shoot-0', startX: Math.round(pageWidth * 0.14), startY: Math.round(pageHeight * 0.08), length: 116, angleDeg: 24, durationSec: 11.3, delaySec: -1.6 },
    { id: 'shoot-1', startX: Math.round(pageWidth * 0.56), startY: Math.round(pageHeight * 0.06), length: 128, angleDeg: 29, durationSec: 17.9, delaySec: -11.2 },
    { id: 'shoot-2', startX: Math.round(pageWidth * 0.30), startY: Math.round(pageHeight * 0.22), length: 94, angleDeg: 22, durationSec: 23.1, delaySec: -18.8 },
    { id: 'shoot-3', startX: Math.round(pageWidth * 0.72), startY: Math.round(pageHeight * 0.16), length: 102, angleDeg: 33, durationSec: 14.7, delaySec: -6.4 },
    { id: 'shoot-4', startX: Math.round(pageWidth * 0.44), startY: Math.round(pageHeight * 0.12), length: 88, angleDeg: 26, durationSec: 27.4, delaySec: -22.9 },
  ];

  return {
    pageWidth,
    pageHeight,
    totalPages,
    pages,
    farStars,
    midStars,
    nearStars,
    nebulaClouds,
    shootingStars,
  };
}

export interface SelectionRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/**
 * Updates a constellation selection array on click.
 * - When `additive` is true (Cmd/Ctrl+click), toggles membership of `targetId`.
 * - When `additive` is false (plain click), replaces the selection with `[targetId]`.
 */
export function toggleMultiSelection(
  currentIds: readonly string[],
  targetId: string,
  additive: boolean,
): string[] {
  if (!targetId) return [...currentIds];
  if (!additive) {
    return [targetId];
  }
  const exists = currentIds.includes(targetId);
  if (exists) {
    return currentIds.filter((id) => id !== targetId);
  }
  return [...currentIds, targetId];
}

/**
 * Normalizes any pair of drag points into a non-negative axis-aligned rectangle.
 */
export function normalizeSelectionRect(
  start: { x: number; y: number },
  current: { x: number; y: number },
): SelectionRect {
  const x = Math.min(start.x, current.x);
  const y = Math.min(start.y, current.y);
  return {
    x,
    y,
    width: Math.abs(current.x - start.x),
    height: Math.abs(current.y - start.y),
  };
}

/**
 * Returns IDs of nodes whose bounding circle intersects the given marquee selection rect.
 */
export function findNodeIdsInSelectionRect(
  nodes: ReadonlyArray<{ id: string; x: number; y: number; radiusPx?: number }>,
  rect: SelectionRect,
): string[] {
  const minX = rect.x;
  const maxX = rect.x + rect.width;
  const minY = rect.y;
  const maxY = rect.y + rect.height;
  const hits: string[] = [];
  for (const node of nodes) {
    const r = Math.max(0, node.radiusPx ?? 0);
    const closestX = Math.max(minX, Math.min(node.x, maxX));
    const closestY = Math.max(minY, Math.min(node.y, maxY));
    const dx = node.x - closestX;
    const dy = node.y - closestY;
    if (dx * dx + dy * dy <= r * r) {
      hits.push(node.id);
    }
  }
  return hits;
}

/**
 * Clamps a floating context menu position inside the viewport with a small safety margin.
 */
export function clampContextMenuPosition(
  x: number,
  y: number,
  menuWidth: number,
  menuHeight: number,
  viewportWidth: number,
  viewportHeight: number,
  paddingPx = 10,
): { x: number; y: number } {
  const maxX = Math.max(paddingPx, viewportWidth - menuWidth - paddingPx);
  const maxY = Math.max(paddingPx, viewportHeight - menuHeight - paddingPx);
  return {
    x: Math.round(Math.max(paddingPx, Math.min(x, maxX))),
    y: Math.round(Math.max(paddingPx, Math.min(y, maxY))),
  };
}

