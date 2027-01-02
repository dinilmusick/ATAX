export type ConstellationMotif =
  | 'brain'
  | 'system-brain'
  | 'cluster'
  | 'orbit'
  | 'flow'
  | 'forest-patch';

export type ConstellationTone = 'primary' | 'secondary' | 'accent';

export type LeafVariant = 'maple' | 'oak' | 'ginkgo' | 'birch';

export interface ConstellationLayoutItemInput {
  id: string;
  label: string;
}

export interface ConstellationLayoutGroupInput {
  id: string;
  label: string;
  subtitle?: string;
  description?: string;
  motif?: ConstellationMotif;
  tone?: ConstellationTone;
  hasAddSlot?: boolean;
  items: ConstellationLayoutItemInput[];
}

export interface PositionedStarNode {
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
}

export interface ConstellationEdge {
  id: string;
  groupId: string;
  fromId: string;
  toId: string;
  fromX: number;
  fromY: number;
  toX: number;
  toY: number;
  tone: ConstellationTone;
  kind: 'primary' | 'branch' | 'add' | 'ambient';
}

export interface AmbientStarPoint {
  id: string;
  x: number;
  y: number;
  r: number;
  brightness: number;
  groupIndex: number;
  twinkleDurationSec: number;
  twinkleDelaySec: number;
  tier: 'dust' | 'mid' | 'bright';
}

export interface ShootingStarSpec {
  id: string;
  startX: number;
  startY: number;
  length: number;
  angleDeg: number;
  durationSec: number;
  delaySec: number;
}

export interface PositionedConstellationGroup {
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
  sectorLeft: number;
  sectorWidth: number;
  headerX: number;
  headerY: number;
  headerAlign: 'left' | 'center';
  showAddSlot: boolean;
  addX: number;
  addY: number;
  addStyle: 'plus-star';
  labelPlacement: 'below' | 'beside';
  nodes: PositionedStarNode[];
  edges: ConstellationEdge[];
}

export interface ConstellationCanvasLayout {
  width: number;
  height: number;
  mode: 'hero-dual' | 'single' | 'multi';
  groups: PositionedConstellationGroup[];
  ambientStars: AmbientStarPoint[];
  ambientEdges: ConstellationEdge[];
  shootingStars: ShootingStarSpec[];
}

const LEAF_VARIANTS: readonly LeafVariant[] = ['maple', 'oak', 'ginkgo', 'birch'];

/** Deterministic FNV-1a hash used for stable scatter angles, leaves, timing, and starfields. */
export function hashConstellationSeed(input: string): number {
  let h = 2166136261;
  for (let i = 0; i < input.length; i += 1) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

function seededUnit(seed: number, step: number): number {
  const mixed = Math.imul(seed ^ (step * 0x9e3779b1), 0x85ebca6b) >>> 0;
  return (mixed % 10000) / 10000;
}

export function leafVariantForId(id: string): LeafVariant {
  return LEAF_VARIANTS[hashConstellationSeed(id) % LEAF_VARIANTS.length];
}

export function leafAngleForId(id: string): number {
  const unit = seededUnit(hashConstellationSeed(id), 7);
  return Math.round((unit * 46 - 23) * 10) / 10;
}

export function shortConstellationLabel(label: string | null | undefined, maxChars = 16): string {
  const safe = typeof label === 'string' ? label : label == null ? '' : String(label);
  if (!safe.trim()) return '';
  const clean = safe
    .replace(/\s*\([^)]*\)\s*/g, ' ')
    .replace(/\s+[—–-]\s+.*$/, '')
    .trim();
  const base = clean || safe.trim();
  const polish = (text: string) => text.replace(/[\s/&,–—-]+$/g, '').trim();
  if (base.length <= maxChars) return polish(base);
  const words = base.split(/\s+/).filter((w) => !/^[/&—–-]+$/.test(w));
  if (words.length >= 2) {
    const first = words[0];
    const last = words[words.length - 1];
    const firstTwo = polish(`${first} ${words[1]}`);
    if (firstTwo.length <= maxChars) return firstTwo;
    const shortPair = polish(`${first} ${last}`);
    if (shortPair.length <= maxChars + 1) return shortPair;
    if (first.length <= maxChars) return polish(first);
  }
  return `${polish(base.slice(0, maxChars - 1))}…`;
}

/**
 * Computes almost-equal horizontal sector shares dynamically weighted by group item count.
 * For 2 groups (e.g. Working Brains vs Long-Term Brains), shares stay clamped inside [0.38, 0.62]
 * so a smaller group still receives generous breathing room beside a larger group.
 */
export function computeProportionalShares(counts: number[]): number[] {
  const n = counts.length;
  if (n === 0) return [];
  if (n === 1) return [1];

  const weights = counts.map((c) => Math.max(1, c) + 1.25);
  const totalWeight = weights.reduce((acc, w) => acc + w, 0);
  const equalShare = 1 / n;

  const blended = weights.map((w) => {
    const countShare = w / totalWeight;
    return 0.54 * equalShare + 0.46 * countShare;
  });

  if (n === 2) {
    const clampedFirst = Math.max(0.38, Math.min(0.62, blended[0]));
    return [clampedFirst, 1 - clampedFirst];
  }

  const sum = blended.reduce((acc, v) => acc + v, 0) || 1;
  return blended.map((v) => v / sum);
}

/** Hard minimum center-to-center distance (px) between constellation nodes so glyphs and labels never overlap. */
export const MIN_CONSTELLATION_NODE_SPACING_PX = 128;

export interface SpacingBounds {
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
}

/**
 * Deterministic pairwise separation solver that guarantees every pair of nodes
 * respects at least `minSpacing` px center-to-center distance (falling back gracefully
 * only when bounds mathematically cannot pack all nodes at that radius, by arranging
 * them on a clean well-spaced spiral/grid centered in the bounds).
 */
export function enforceMinNodeSpacing<T extends { x: number; y: number }>(
  nodes: T[],
  minSpacing = MIN_CONSTELLATION_NODE_SPACING_PX,
  bounds?: SpacingBounds,
): T[] {
  const count = nodes.length;
  if (count <= 1) return nodes;

  const target = Math.max(40, minSpacing);
  const eps = 0.01;
  const maxPasses = 96;

  // Work on a shallow mutable copy of coordinates
  const pts = nodes.map((n, i) => ({
    x: Number.isFinite(n.x) ? n.x : 0,
    y: Number.isFinite(n.y) ? n.y : 0,
    i,
  }));

  const clampPt = (p: { x: number; y: number }) => {
    if (!bounds) return;
    if (bounds.maxX > bounds.minX) {
      p.x = Math.max(bounds.minX, Math.min(bounds.maxX, p.x));
    }
    if (bounds.maxY > bounds.minY) {
      p.y = Math.max(bounds.minY, Math.min(bounds.maxY, p.y));
    }
  };

  for (let pass = 0; pass < maxPasses; pass += 1) {
    let maxViolation = 0;
    for (let i = 0; i < count; i += 1) {
      for (let j = i + 1; j < count; j += 1) {
        const a = pts[i];
        const b = pts[j];
        let dx = b.x - a.x;
        let dy = b.y - a.y;
        let dist = Math.hypot(dx, dy);
        if (dist < eps) {
          // Deterministic break when nodes coincide exactly.
          const angle = (i * 2.3999632 + j * 0.7) % (Math.PI * 2);
          dx = Math.cos(angle);
          dy = Math.sin(angle);
          dist = 1;
        }
        if (dist < target) {
          const violation = target - dist;
          if (violation > maxViolation) maxViolation = violation;
          const push = violation * 0.54;
          const ux = dx / dist;
          const uy = dy / dist;
          a.x -= ux * push;
          a.y -= uy * push;
          b.x += ux * push;
          b.y += uy * push;
          clampPt(a);
          clampPt(b);
        }
      }
    }
    if (maxViolation <= 0.25) break;
  }

  // Verify if tight clamping left any hard violation; if so, compute a relaxed
  // phyllotaxis/grid fallback guaranteed to preserve minimum spacing.
  let minPairDist = Infinity;
  for (let i = 0; i < count; i += 1) {
    for (let j = i + 1; j < count; j += 1) {
      const d = Math.hypot(pts[j].x - pts[i].x, pts[j].y - pts[i].y);
      if (d < minPairDist) minPairDist = d;
    }
  }

  if (minPairDist < target - 0.5 && bounds) {
    const cx = (bounds.minX + bounds.maxX) * 0.5;
    const cy = (bounds.minY + bounds.maxY) * 0.5;
    const availW = Math.max(target, bounds.maxX - bounds.minX);
    const availH = Math.max(target, bounds.maxY - bounds.minY);
    const stepX = Math.max(target * 1.02, availW / Math.max(1, Math.ceil(Math.sqrt(count * (availW / Math.max(1, availH))))));
    const cols = Math.max(1, Math.floor(availW / target) + 1);
    const rows = Math.ceil(count / cols);
    const useCols = Math.min(count, Math.max(2, Math.min(cols, Math.ceil(Math.sqrt(count * 1.45)))));
    const useRows = Math.ceil(count / useCols);
    const usedW = (useCols - 1) * Math.max(target, Math.min(stepX, target * 1.35));
    const spacingX = useCols > 1 ? Math.max(target, usedW / (useCols - 1)) : 0;
    const spacingY = useRows > 1 ? Math.max(target * 0.96, Math.min(target * 1.25, availH / (useRows - 1))) : 0;
    const effectiveSpacingY = Math.hypot(spacingX * 0.5, spacingY) >= target && useRows > 1
      ? spacingY
      : target;
    const startY = cy - ((rows > 0 ? useRows - 1 : 0) * effectiveSpacingY) * 0.5;

    for (let i = 0; i < count; i += 1) {
      const r = Math.floor(i / useCols);
      const c = i % useCols;
      const itemsInRow = r === useRows - 1 ? count - r * useCols : useCols;
      const stagger = useRows > 1 && r % 2 === 1 && itemsInRow === useCols ? spacingX * 0.2 : 0;
      const rowStartX = cx - ((itemsInRow - 1) * spacingX) * 0.5 + stagger;
      pts[i].x = rowStartX + c * spacingX;
      pts[i].y = startY + r * effectiveSpacingY;
    }

    // One quick unbounded nudge pass so staggered rows keep exact >= target distance.
    for (let pass = 0; pass < 24; pass += 1) {
      let moved = false;
      for (let i = 0; i < count; i += 1) {
        for (let j = i + 1; j < count; j += 1) {
          const dx = pts[j].x - pts[i].x;
          const dy = pts[j].y - pts[i].y;
          const d = Math.hypot(dx, dy) || 0.01;
          if (d < target) {
            const push = (target - d) * 0.52;
            pts[i].x -= (dx / d) * push;
            pts[i].y -= (dy / d) * push;
            pts[j].x += (dx / d) * push;
            pts[j].y += (dy / d) * push;
            moved = true;
          }
        }
      }
      if (!moved) break;
    }
  }

  return nodes.map((n, i) => ({
    ...n,
    x: Math.round(pts[i].x * 10) / 10,
    y: Math.round(pts[i].y * 10) / 10,
  }));
}

/**
 * Ultra-light deterministic force-directed solver designed for low-spec / 2014 hardware.
 * Runs a bounded ~54 tick equilibrium pass once per layout change (zero rAF loops,
 * zero external graph bundle overhead). Applies harmonic centering toward (cx, cy),
 * pairwise Coulomb repulsion to prevent overlap, velocity damping, and soft elliptic bounds.
 */
function runLightForceGroupSimulation(
  items: ConstellationLayoutItemInput[],
  cx: number,
  cy: number,
  rx: number,
  ry: number,
  groupId: string,
): PositionedStarNode[] {
  const count = items.length;
  if (count === 0) return [];

  const safeRx = Math.max(64, rx);
  const safeRy = Math.max(54, ry);

  if (count === 1) {
    const item = items[0];
    const seed = hashConstellationSeed(`${groupId}:${item.id}`);
    return [
      {
        id: item.id,
        groupId,
        label: item.label,
        x: Math.round(cx * 10) / 10,
        y: Math.round(cy * 10) / 10,
        index: 0,
        totalInGroup: 1,
        angleDeg: leafAngleForId(item.id),
        leafVariant: leafVariantForId(item.id),
        scale: 1,
        wobbleDurationSec: Math.round((13.5 + seededUnit(seed, 11) * 7.5) * 10) / 10,
        wobbleDelaySec: -Math.round(seededUnit(seed, 13) * 160) / 10,
        glowDurationSec: Math.round((6.8 + seededUnit(seed, 17) * 4.6) * 10) / 10,
        glowDelaySec: -Math.round(seededUnit(seed, 19) * 90) / 10,
      },
    ];
  }

  // Golden-angle initial placement with slight deterministic jitter.
  const golden = Math.PI * (3 - Math.sqrt(5));
  const sim = items.map((item, idx) => {
    const seed = hashConstellationSeed(`${groupId}:${item.id}`);
    const t = (idx + 0.55) / (count + 0.15);
    const radiusFactor = count === 2 ? 0.54 : 0.24 + 0.62 * Math.sqrt(t);
    const angle =
      count === 2
        ? idx === 0
          ? -Math.PI * 0.85
          : Math.PI * 0.15
        : idx * golden + (seededUnit(seed, 3) - 0.5) * 0.35;
    return {
      item,
      seed,
      x: cx + Math.cos(angle) * safeRx * radiusFactor,
      y: cy + Math.sin(angle) * safeRy * radiusFactor,
      vx: 0,
      vy: 0,
    };
  });

  const targetSep = count > 12 ? 90 : count > 7 ? 106 : 118;
  const springK = 0.032;
  const repulsionK = targetSep * targetSep * 0.72;
  const damping = 0.82;
  const ticks = 54;

  for (let tick = 0; tick < ticks; tick += 1) {
    // Pairwise repulsion (short-range Coulomb + hard overlap push).
    for (let i = 0; i < count; i += 1) {
      const a = sim[i];
      for (let j = i + 1; j < count; j += 1) {
        const b = sim[j];
        let dx = b.x - a.x;
        let dy = b.y - a.y;
        const distSq = dx * dx + dy * dy;
        const dist = Math.sqrt(distSq) || 0.01;
        if (dx === 0 && dy === 0) {
          dx = 0.5;
          dy = 0.5;
        }
        const ux = dx / dist;
        const uy = dy / dist;

        let force = 0;
        if (dist < targetSep) {
          force = (targetSep - dist) * 0.42 + repulsionK / Math.max(distSq, 140);
        } else if (dist < targetSep * 2.1) {
          force = repulsionK / Math.max(distSq, 400);
        }

        if (force > 0) {
          const fx = ux * force;
          const fy = uy * force;
          a.vx -= fx;
          a.vy -= fy;
          b.vx += fx;
          b.vy += fy;
        }
      }
    }

    // Centering spring + velocity integration + soft elliptical boundary clamp.
    for (let i = 0; i < count; i += 1) {
      const p = sim[i];
      p.vx += (cx - p.x) * springK;
      p.vy += (cy - p.y) * springK;

      p.vx *= damping;
      p.vy *= damping;

      // Clamp step size to prevent jitter explosions.
      const speed = Math.hypot(p.vx, p.vy);
      const maxStep = 14;
      if (speed > maxStep) {
        const scale = maxStep / speed;
        p.vx *= scale;
        p.vy *= scale;
      }

      p.x += p.vx;
      p.y += p.vy;

      const nx = (p.x - cx) / (safeRx * 0.94);
      const ny = (p.y - cy) / (safeRy * 0.92);
      const normDist = Math.hypot(nx, ny);
      if (normDist > 1) {
        p.x = cx + (nx / normDist) * safeRx * 0.94;
        p.y = cy + (ny / normDist) * safeRy * 0.92;
      }
    }
  }

  // Enforce hard minimum center-to-center spacing so glyphs and labels never overlap.
  const spacedSim = enforceMinNodeSpacing(sim, count > 12 ? 96 : count > 7 ? 108 : 118);

  return spacedSim.map((p, idx) => ({
    id: p.item.id,
    groupId,
    label: p.item.label,
    x: Math.round(p.x * 10) / 10,
    y: Math.round(p.y * 10) / 10,
    index: idx,
    totalInGroup: count,
    angleDeg: leafAngleForId(p.item.id),
    leafVariant: leafVariantForId(p.item.id),
    scale: count > 10 ? 0.92 : 1,
    wobbleDurationSec: Math.round((13.5 + seededUnit(p.seed, 11) * 7.5) * 10) / 10,
    wobbleDelaySec: -Math.round(seededUnit(p.seed, 13) * 160) / 10,
    glowDurationSec: Math.round((6.8 + seededUnit(p.seed, 17) * 4.6) * 10) / 10,
    glowDelaySec: -Math.round(seededUnit(p.seed, 19) * 90) / 10,
  }));
}

function buildAmbientField(
  width: number,
  height: number,
  seedKey: string,
): {
  ambientStars: AmbientStarPoint[];
  ambientEdges: ConstellationEdge[];
  shootingStars: ShootingStarSpec[];
} {
  const seed = hashConstellationSeed(seedKey);
  const ambientStars: AmbientStarPoint[] = [];
  const starCount = Math.min(68, Math.max(46, Math.round((width * height) / 12500)));

  for (let i = 0; i < starCount; i += 1) {
    const x = 24 + seededUnit(seed, i * 5 + 1) * (width - 48);
    const y = 24 + seededUnit(seed, i * 5 + 2) * (height - 48);
    const tierRoll = seededUnit(seed, i * 5 + 3);
    const tier: AmbientStarPoint['tier'] =
      tierRoll > 0.86 ? 'bright' : tierRoll > 0.45 ? 'mid' : 'dust';
    const r =
      tier === 'bright'
        ? 2.2 + seededUnit(seed, i * 5 + 4) * 1.1
        : tier === 'mid'
          ? 1.4 + seededUnit(seed, i * 5 + 4) * 0.7
          : 0.9 + seededUnit(seed, i * 5 + 4) * 0.45;
    const b =
      tier === 'bright'
        ? 0.78 + seededUnit(seed, i * 5 + 5) * 0.2
        : tier === 'mid'
          ? 0.48 + seededUnit(seed, i * 5 + 5) * 0.3
          : 0.26 + seededUnit(seed, i * 5 + 5) * 0.26;
    const twinkleDurationSec =
      tier === 'bright'
        ? 3.2 + seededUnit(seed, i * 7 + 2) * 3.1
        : tier === 'mid'
          ? 4.0 + seededUnit(seed, i * 7 + 3) * 3.8
          : 4.8 + seededUnit(seed, i * 7 + 4) * 4.4;
    const twinkleDelaySec = -Math.round(seededUnit(seed, i * 7 + 5) * 80) / 10;

    ambientStars.push({
      id: `amb-s-${i}`,
      x: Math.round(x),
      y: Math.round(y),
      r: Math.round(r * 10) / 10,
      brightness: Math.round(b * 100) / 100,
      groupIndex: i % 3,
      twinkleDurationSec: Math.round(twinkleDurationSec * 10) / 10,
      twinkleDelaySec,
      tier,
    });
  }

  // Sparse occasional diagonal shooting stars (pure CSS opacity + transform).
  const shootingStars: ShootingStarSpec[] = [
    {
      id: 'shoot-0',
      startX: Math.round(width * 0.14),
      startY: Math.round(height * 0.08),
      length: 92,
      angleDeg: 26,
      durationSec: 13.5,
      delaySec: -2.0,
    },
    {
      id: 'shoot-1',
      startX: Math.round(width * 0.56),
      startY: Math.round(height * 0.06),
      length: 108,
      angleDeg: 31,
      durationSec: 17.0,
      delaySec: -9.5,
    },
    {
      id: 'shoot-2',
      startX: Math.round(width * 0.34),
      startY: Math.round(height * 0.24),
      length: 78,
      angleDeg: 24,
      durationSec: 21.0,
      delaySec: -15.2,
    },
    {
      id: 'shoot-3',
      startX: Math.round(width * 0.72),
      startY: Math.round(height * 0.22),
      length: 84,
      angleDeg: 34,
      durationSec: 15.8,
      delaySec: -5.4,
    },
  ];

  // Edges are intentionally omitted everywhere per user direction.
  return { ambientStars, ambientEdges: [], shootingStars };
}

export function computeConstellationLayout(
  groups: ConstellationLayoutGroupInput[],
  options?: { width?: number },
): ConstellationCanvasLayout {
  const width = Math.max(960, options?.width ?? 1280);
  const nonEmpty = groups.filter((g) => g.items.length > 0 || g.hasAddSlot);

  if (nonEmpty.length === 0) {
    const height = 420;
    const ambient = buildAmbientField(width, height, 'empty');
    return {
      width,
      height,
      mode: 'single',
      groups: [],
      ...ambient,
    };
  }

  const isHeroDual =
    nonEmpty.length >= 2 &&
    nonEmpty[0].motif === 'brain' &&
    nonEmpty.some((g) => g.motif === 'system-brain');

  if (isHeroDual) {
    const primaryCount = nonEmpty.length === 2 ? 2 : Math.min(2, nonEmpty.length);
    const primaryRow = nonEmpty.slice(0, primaryCount);
    const extraGroups = nonEmpty.slice(primaryCount);
    const padX = 36;
    const usableW = width - padX * 2;
    const topMaxItems = Math.max(...primaryRow.map((g) => g.items.length), 1);
    const primaryRowH = Math.max(460, Math.min(590, 390 + Math.ceil(Math.sqrt(topMaxItems)) * 42));
    const hasExtra = extraGroups.length > 0;
    const extraRowH = hasExtra ? 290 : 0;
    const height = primaryRowH + extraRowH + 88; // extra room for lower-third fading group title

    const positioned: PositionedConstellationGroup[] = [];
    const shares = computeProportionalShares(primaryRow.map((g) => g.items.length));

    let cursorX = padX;
    primaryRow.forEach((group, idx) => {
      const sectorW = Math.round(usableW * shares[idx]);
      const sectorLeft = cursorX;
      cursorX += sectorW;

      const cx = Math.round(sectorLeft + sectorW * 0.5);
      const cy = Math.round(primaryRowH * 0.48);
      const rx = Math.max(115, Math.min(sectorW * 0.41, 270));
      const ry = Math.max(105, Math.min(primaryRowH * 0.34, 185));
      const addX = Math.round(
        idx === 0 ? Math.max(sectorLeft + 52, cx - rx * 0.56) : Math.min(sectorLeft + sectorW - 52, cx + rx * 0.56),
      );
      const addY = Math.round(Math.min(primaryRowH - 42, cy + ry * 0.78));
      const motif = group.motif ?? 'cluster';
      const nodes = runLightForceGroupSimulation(group.items, cx, cy, rx, ry, group.id);

      positioned.push({
        id: group.id,
        label: group.label,
        subtitle: group.subtitle,
        description: group.description,
        motif,
        tone: group.tone ?? (idx === 0 ? 'primary' : 'secondary'),
        cx,
        cy,
        rx,
        ry,
        sectorLeft,
        sectorWidth: sectorW,
        headerX: Math.round(cx),
        headerY: Math.round(height - 102),
        headerAlign: 'center',
        showAddSlot: Boolean(group.hasAddSlot),
        addX,
        addY,
        addStyle: 'plus-star',
        labelPlacement: 'below',
        nodes,
        edges: [],
      });
    });

    if (hasExtra) {
      const extraShares = computeProportionalShares(extraGroups.map((g) => g.items.length));
      let exX = padX;
      const exCy = primaryRowH + Math.round(extraRowH * 0.48);
      extraGroups.forEach((group, idx) => {
        const sectorW = Math.round(usableW * extraShares[idx]);
        const sectorLeft = exX;
        exX += sectorW;
        const cx = Math.round(sectorLeft + sectorW * 0.5);
        const rx = Math.max(96, Math.min(sectorW * 0.39, 240));
        const ry = Math.max(72, Math.min(extraRowH * 0.34, 110));
        const addX = Math.round(Math.min(sectorLeft + sectorW - 44, cx + rx + 18));
        const addY = Math.round(exCy + ry * 0.45);
        const nodes = runLightForceGroupSimulation(group.items, cx, exCy, rx, ry, group.id);
        positioned.push({
          id: group.id,
          label: group.label,
          subtitle: group.subtitle,
          description: group.description,
          motif: group.motif ?? 'cluster',
          tone: group.tone ?? 'accent',
          cx,
          cy: exCy,
          rx,
          ry,
          sectorLeft,
          sectorWidth: sectorW,
          headerX: Math.round(width / 2),
          headerY: Math.round(height - 96),
          headerAlign: 'center',
          showAddSlot: Boolean(group.hasAddSlot),
          addX,
          addY,
          addStyle: 'plus-star',
          labelPlacement: 'below',
          nodes,
          edges: [],
        });
      });
    }

    const ambient = buildAmbientField(width, height, nonEmpty.map((g) => g.id).join('|'));
    return { width, height, mode: 'hero-dual', groups: positioned, ...ambient };
  }

  if (nonEmpty.length === 1) {
    const group = nonEmpty[0];
    const motif = group.motif ?? 'cluster';
    const itemCount = group.items.length;
    const height = Math.max(460, 360 + Math.ceil(itemCount / 5) * 90);
    const cx = Math.round(width * 0.5);
    const cy = Math.round(height * 0.43);
    const rx = Math.min(width * 0.38, Math.max(175, Math.sqrt(Math.max(1, itemCount)) * 124));
    const ry = Math.min(height * 0.28, Math.max(108, Math.sqrt(Math.max(1, itemCount)) * 68));
    const addX = Math.min(width - 68, cx + Math.round(rx * 0.88) + 34);
    const addY = Math.round(cy + ry * 0.32);
    const nodes = runLightForceGroupSimulation(group.items, cx, cy, rx, ry, group.id);
    const positioned: PositionedConstellationGroup = {
      id: group.id,
      label: group.label,
      subtitle: group.subtitle,
      description: group.description,
      motif,
      tone: group.tone ?? 'primary',
      cx,
      cy,
      rx,
      ry,
      sectorLeft: 32,
      sectorWidth: width - 64,
      headerX: Math.round(width / 2),
      headerY: Math.round(height - 96),
      headerAlign: 'center',
      showAddSlot: Boolean(group.hasAddSlot),
      addX,
      addY,
      addStyle: 'plus-star',
      labelPlacement: 'below',
      nodes,
      edges: [],
    };
    const ambient = buildAmbientField(width, height, group.id);
    return { width, height, mode: 'single', groups: [positioned], ...ambient };
  }

  // Multi-group constellation field (Accounts, LLM models, Capabilities, Workflows, Hydra/Terra/Ferna).
  const cols = nonEmpty.length <= 2 ? 2 : nonEmpty.length <= 4 ? 2 : 3;
  const rows = Math.ceil(nonEmpty.length / cols);
  const padX = 40;
  const padTop = 36;
  const usableW = width - padX * 2;

  const rowHeights: number[] = [];
  for (let r = 0; r < rows; r += 1) {
    let maxItemsInRow = 1;
    for (let c = 0; c < cols; c += 1) {
      const idx = r * cols + c;
      if (idx < nonEmpty.length) {
        maxItemsInRow = Math.max(maxItemsInRow, nonEmpty[idx].items.length);
      }
    }
    rowHeights.push(Math.max(255, Math.min(420, 210 + Math.ceil(Math.sqrt(maxItemsInRow)) * 62)));
  }

  const totalHeight = Math.max(
    490,
    padTop + rowHeights.reduce((acc, h) => acc + h, 0) + 104,
  );

  const positioned: PositionedConstellationGroup[] = [];
  let cursorY = padTop;

  for (let r = 0; r < rows; r += 1) {
    const rowH = rowHeights[r];
    const rowStart = r * cols;
    const rowItems = nonEmpty.slice(rowStart, rowStart + cols);
    const shares = computeProportionalShares(rowItems.map((g) => g.items.length));
    let cursorX = padX;

    rowItems.forEach((group, c) => {
      const idx = rowStart + c;
      const sectorW = Math.round(usableW * shares[c]);
      const sectorLeft = cursorX;
      cursorX += sectorW;

      const tone: ConstellationTone =
        group.tone ?? (idx % 3 === 1 ? 'secondary' : idx % 3 === 2 ? 'accent' : 'primary');
      const motif: ConstellationMotif = group.motif ?? 'cluster';
      const staggerY = rowItems.length > 1 && c % 2 === 1 ? 12 : -10;
      const cx = Math.round(sectorLeft + sectorW * 0.5);
      const cy = Math.round(cursorY + rowH * 0.48 + staggerY);
      const rx = Math.max(88, Math.min(sectorW * 0.39, 130 + Math.sqrt(Math.max(1, group.items.length)) * 28));
      const ry = Math.max(66, Math.min(rowH * 0.34, 68 + Math.sqrt(Math.max(1, group.items.length)) * 22));
      const addX = Math.round(Math.min(sectorLeft + sectorW - 36, cx + rx * 0.85 + 22));
      const addY = Math.round(Math.min(totalHeight - 108, cy + ry * 0.52));
      const nodes = runLightForceGroupSimulation(group.items, cx, cy, rx, ry, group.id);

      positioned.push({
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
        sectorLeft,
        sectorWidth: sectorW,
        headerX: Math.round(width / 2),
        headerY: Math.round(totalHeight - 96),
        headerAlign: 'center',
        showAddSlot: Boolean(group.hasAddSlot),
        addX,
        addY,
        addStyle: 'plus-star',
        labelPlacement: 'below',
        nodes,
        edges: [],
      });
    });

    cursorY += rowH;
  }

  const ambient = buildAmbientField(
    width,
    totalHeight,
    nonEmpty.map((g) => `${g.id}:${g.items.length}`).join('|'),
  );
  return {
    width,
    height: totalHeight,
    mode: 'multi',
    groups: positioned,
    ...ambient,
  };
}

export interface HoverCardPlacement {
  leftPx: number;
  topPx: number;
  anchor: 'below' | 'above';
}

export function computeHoverCardPlacement(
  nodeX: number,
  nodeY: number,
  canvasWidth: number,
  canvasHeight: number,
  cardWidth = 340,
  cardHeight = 128,
): HoverCardPlacement {
  const margin = canvasWidth < 520 ? 12 : 20;
  const effectiveCardWidth = Math.max(
    200,
    Math.min(cardWidth, Math.max(200, canvasWidth - margin * 2)),
  );
  const half = effectiveCardWidth / 2;
  const maxLeft = Math.max(margin, canvasWidth - effectiveCardWidth - margin);
  const leftPx = Math.max(margin, Math.min(maxLeft, nodeX - half));
  const preferBelow = nodeY < canvasHeight - cardHeight - 78;
  const topPx = preferBelow
    ? Math.min(Math.max(16, canvasHeight - cardHeight - 16), nodeY + 56)
    : Math.max(16, nodeY - cardHeight - 46);
  return {
    leftPx: Math.round(leftPx),
    topPx: Math.round(topPx),
    anchor: preferBelow ? 'below' : 'above',
  };
}
