import type {
  AgoraBoardRecord,
  BoardAnchorSide,
  BoardArrowBinding,
  BoardArrowElement,
  BoardArrowHead,
  BoardArrowRouting,
  BoardBlueprintId,
  BoardBounds,
  BoardBrowserElement,
  BoardElement,
  BoardElementReference,
  BoardElementStyle,
  BoardFlowchartEdgeSpec,
  BoardFlowchartNodeSpec,
  BoardFrameElement,
  BoardHistoryState,
  BoardOp,
  BoardOpsPayload,
  BoardPoint,
  BoardShapeElement,
  BoardShapeKind,
  BoardStickyElement,
  BoardStrokeElement,
  BoardTextElement,
  BoardViewport,
  MiniChatWidgetState,
} from '../types/agoraBoard';

export const BOARD_MIN_ZOOM = 0.2;
export const BOARD_MAX_ZOOM = 3.0;
export const BOARD_GRID_SIZE = 24;
const BOARD_STORAGE_PREFIX = 'atax.agora.boards.v1.';
const ACTIVE_BOARD_PREFIX = 'atax.agora.activeBoard.v1.';
const MINI_CHAT_STORAGE_KEY = 'atax.agora.miniChatWidget.v1';

export const BOARD_STROKE_SWATCHES: ReadonlyArray<{ label: string; hex: string }> = [
  { label: 'Chalk', hex: '#F1F5F9' },
  { label: 'Mist', hex: '#94A3B8' },
  { label: 'Sky', hex: '#38BDF8' },
  { label: 'Indigo', hex: '#818CF8' },
  { label: 'Emerald', hex: '#34D399' },
  { label: 'Amber', hex: '#FBBF24' },
  { label: 'Rose', hex: '#FB7185' },
  { label: 'Violet', hex: '#C084FC' },
];

export const BOARD_FILL_SWATCHES: ReadonlyArray<{ label: string; hex: string }> = [
  { label: 'None', hex: 'transparent' },
  { label: 'Glass', hex: 'rgba(255, 255, 255, 0.08)' },
  { label: 'Sky', hex: 'rgba(56, 189, 248, 0.16)' },
  { label: 'Indigo', hex: 'rgba(129, 140, 248, 0.18)' },
  { label: 'Emerald', hex: 'rgba(52, 211, 153, 0.16)' },
  { label: 'Amber', hex: 'rgba(251, 191, 36, 0.18)' },
  { label: 'Rose', hex: 'rgba(251, 113, 133, 0.16)' },
  { label: 'Violet', hex: 'rgba(192, 132, 252, 0.16)' },
];

export const BOARD_STICKY_TONES: ReadonlyArray<{ label: string; bg: string; border: string; text: string }> = [
  { label: 'Amber', bg: 'rgba(251, 191, 36, 0.16)', border: 'rgba(251, 191, 36, 0.42)', text: '#FEF3C7' },
  { label: 'Sky', bg: 'rgba(56, 189, 248, 0.14)', border: 'rgba(56, 189, 248, 0.38)', text: '#E0F2FE' },
  { label: 'Emerald', bg: 'rgba(52, 211, 153, 0.14)', border: 'rgba(52, 211, 153, 0.38)', text: '#D1FAE5' },
  { label: 'Rose', bg: 'rgba(251, 113, 133, 0.14)', border: 'rgba(251, 113, 133, 0.38)', text: '#FFE4E6' },
  { label: 'Violet', bg: 'rgba(192, 132, 252, 0.14)', border: 'rgba(192, 132, 252, 0.38)', text: '#F3E8FF' },
  { label: 'Frost', bg: 'rgba(255, 255, 255, 0.08)', border: 'rgba(255, 255, 255, 0.24)', text: '#F1F5F9' },
];

export const DEFAULT_BOARD_STYLE: BoardElementStyle = {
  stroke: '#E2E8F0',
  fill: 'rgba(255, 255, 255, 0.06)',
  fillStyle: 'translucent',
  strokeWidth: 2,
  strokeStyle: 'solid',
  opacity: 1,
  fontSize: 14,
  textAlign: 'center',
};

let localIdSeq = 0;

export function makeBoardId(prefix = 'el'): string {
  localIdSeq += 1;
  const rand = Math.random().toString(36).slice(2, 7);
  return `${prefix}_${Date.now().toString(36)}_${localIdSeq.toString(36)}_${rand}`;
}

export function clampBoardZoom(zoom: number): number {
  if (!Number.isFinite(zoom)) return 1;
  return Math.round(Math.max(BOARD_MIN_ZOOM, Math.min(BOARD_MAX_ZOOM, zoom)) * 100) / 100;
}

export function snapCoord(value: number, gridSize = BOARD_GRID_SIZE, enabled = false): number {
  if (!enabled || !Number.isFinite(gridSize) || gridSize <= 0) return value;
  return Math.round(value / gridSize) * gridSize;
}

export function screenToWorld(screenX: number, screenY: number, viewport: BoardViewport): BoardPoint {
  const z = clampBoardZoom(viewport.zoom);
  return {
    x: (screenX - viewport.x) / z,
    y: (screenY - viewport.y) / z,
  };
}

export function worldToScreen(worldX: number, worldY: number, viewport: BoardViewport): BoardPoint {
  const z = clampBoardZoom(viewport.zoom);
  return {
    x: worldX * z + viewport.x,
    y: worldY * z + viewport.y,
  };
}

export function zoomBoardAtPoint(
  viewport: BoardViewport,
  nextZoomRaw: number,
  screenAnchorX: number,
  screenAnchorY: number
): BoardViewport {
  const nextZoom = clampBoardZoom(nextZoomRaw);
  const worldPt = screenToWorld(screenAnchorX, screenAnchorY, viewport);
  return {
    zoom: nextZoom,
    x: screenAnchorX - worldPt.x * nextZoom,
    y: screenAnchorY - worldPt.y * nextZoom,
  };
}

export function normalizeRect(x1: number, y1: number, x2: number, y2: number): BoardBounds {
  return {
    x: Math.min(x1, x2),
    y: Math.min(y1, y2),
    width: Math.abs(x2 - x1),
    height: Math.abs(y2 - y1),
  };
}

export function getElementBounds(el: BoardElement, allElements: BoardElement[] = []): BoardBounds {
  if (el.kind === 'arrow' || el.kind === 'line') {
    const pts = resolveArrowEndpoints(el, allElements);
    const minX = Math.min(pts.x1, pts.x2);
    const minY = Math.min(pts.y1, pts.y2);
    return {
      x: minX,
      y: minY,
      width: Math.max(8, Math.abs(pts.x2 - pts.x1)),
      height: Math.max(8, Math.abs(pts.y2 - pts.y1)),
    };
  }
  if (el.kind === 'stroke') {
    if (el.points.length === 0) return { x: el.x, y: el.y, width: 1, height: 1 };
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const p of el.points) {
      if (p.x < minX) minX = p.x;
      if (p.y < minY) minY = p.y;
      if (p.x > maxX) maxX = p.x;
      if (p.y > maxY) maxY = p.y;
    }
    return {
      x: minX,
      y: minY,
      width: Math.max(4, maxX - minX),
      height: Math.max(4, maxY - minY),
    };
  }
  if (el.kind === 'browser' && el.minimized) {
    return { x: el.x, y: el.y, width: Math.max(260, el.width), height: 48 };
  }
  return {
    x: el.x,
    y: el.y,
    width: Math.max(16, el.width),
    height: Math.max(16, el.height),
  };
}

export function getSelectionBounds(elements: BoardElement[], allElements: BoardElement[] = []): BoardBounds | null {
  if (elements.length === 0) return null;
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const el of elements) {
    const b = getElementBounds(el, allElements);
    minX = Math.min(minX, b.x);
    minY = Math.min(minY, b.y);
    maxX = Math.max(maxX, b.x + b.width);
    maxY = Math.max(maxY, b.y + b.height);
  }
  return { x: minX, y: minY, width: maxX - minX, height: maxY - minY };
}

export function fitBoundsToViewport(
  bounds: BoardBounds,
  viewWidth: number,
  viewHeight: number,
  padding = 96
): BoardViewport {
  const safeW = Math.max(200, viewWidth - padding * 2);
  const safeH = Math.max(200, viewHeight - padding * 2);
  const bw = Math.max(40, bounds.width);
  const bh = Math.max(40, bounds.height);
  const zoom = clampBoardZoom(Math.min(1.2, safeW / bw, safeH / bh));
  const cx = bounds.x + bounds.width / 2;
  const cy = bounds.y + bounds.height / 2;
  return {
    zoom,
    x: viewWidth / 2 - cx * zoom,
    y: viewHeight / 2 - cy * zoom,
  };
}

export function getShapeAnchorPoint(el: BoardElement, anchor: BoardAnchorSide): BoardPoint {
  const b = el.kind === 'browser' && el.minimized
    ? { x: el.x, y: el.y, width: Math.max(260, el.width), height: 48 }
    : { x: el.x, y: el.y, width: el.width, height: el.height };
  switch (anchor) {
    case 'top':
      return { x: b.x + b.width / 2, y: b.y };
    case 'right':
      return { x: b.x + b.width, y: b.y + b.height / 2 };
    case 'bottom':
      return { x: b.x + b.width / 2, y: b.y + b.height };
    case 'left':
      return { x: b.x, y: b.y + b.height / 2 };
    default:
      return { x: b.x + b.width / 2, y: b.y + b.height / 2 };
  }
}

export function isConnectableElement(el: BoardElement): boolean {
  return el.kind === 'shape' || el.kind === 'sticky' || el.kind === 'frame' || el.kind === 'browser' || el.kind === 'text';
}

export function findNearestAnchor(
  point: BoardPoint,
  elements: BoardElement[],
  excludeIds: Set<string> = new Set(),
  snapDistance = 30
): { elementId: string; anchor: BoardAnchorSide; point: BoardPoint; distance: number } | null {
  const sides: BoardAnchorSide[] = ['top', 'right', 'bottom', 'left'];
  let best: { elementId: string; anchor: BoardAnchorSide; point: BoardPoint; distance: number } | null = null;
  for (const el of elements) {
    if (excludeIds.has(el.id) || !isConnectableElement(el)) continue;
    for (const anchor of sides) {
      const p = getShapeAnchorPoint(el, anchor);
      const distance = Math.hypot(point.x - p.x, point.y - p.y);
      if (distance <= snapDistance && (!best || distance < best.distance)) {
        best = { elementId: el.id, anchor, point: p, distance };
      }
    }
    const b = getElementBounds(el, elements);
    if (
      point.x >= b.x &&
      point.x <= b.x + b.width &&
      point.y >= b.y &&
      point.y <= b.y + b.height
    ) {
      for (const anchor of sides) {
        const p = getShapeAnchorPoint(el, anchor);
        const distance = Math.hypot(point.x - p.x, point.y - p.y);
        if (!best || distance < best.distance) {
          best = { elementId: el.id, anchor, point: p, distance };
        }
      }
    }
  }
  return best;
}

export function chooseAutoAnchors(
  source: BoardElement,
  target: BoardElement
): { start: BoardAnchorSide; end: BoardAnchorSide } {
  const scx = source.x + source.width / 2;
  const scy = source.y + source.height / 2;
  const tcx = target.x + target.width / 2;
  const tcy = target.y + target.height / 2;
  const dx = tcx - scx;
  const dy = tcy - scy;
  if (Math.abs(dx) >= Math.abs(dy)) {
    return dx >= 0 ? { start: 'right', end: 'left' } : { start: 'left', end: 'right' };
  }
  return dy >= 0 ? { start: 'bottom', end: 'top' } : { start: 'top', end: 'bottom' };
}

export function resolveArrowEndpoints(
  arrow: BoardArrowElement,
  allElements: BoardElement[]
): { x1: number; y1: number; x2: number; y2: number; startAnchor: BoardAnchorSide; endAnchor: BoardAnchorSide } {
  const byId = new Map(allElements.map((e) => [e.id, e]));
  const src = arrow.startBinding ? byId.get(arrow.startBinding.elementId) : undefined;
  const dst = arrow.endBinding ? byId.get(arrow.endBinding.elementId) : undefined;

  let startAnchor: BoardAnchorSide = arrow.startBinding?.anchor || 'right';
  let endAnchor: BoardAnchorSide = arrow.endBinding?.anchor || 'left';

  if (src && dst && arrow.startBinding?.anchor === 'center' && arrow.endBinding?.anchor === 'center') {
    const auto = chooseAutoAnchors(src, dst);
    startAnchor = auto.start;
    endAnchor = auto.end;
  }

  const p1 = src ? getShapeAnchorPoint(src, startAnchor) : { x: arrow.x1, y: arrow.y1 };
  const p2 = dst ? getShapeAnchorPoint(dst, endAnchor) : { x: arrow.x2, y: arrow.y2 };
  return { x1: p1.x, y1: p1.y, x2: p2.x, y2: p2.y, startAnchor, endAnchor };
}

export function computeArrowSvgPath(
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  routing: BoardArrowRouting = 'curved',
  startAnchor: BoardAnchorSide = 'right',
  endAnchor: BoardAnchorSide = 'left'
): { d: string; labelX: number; labelY: number } {
  if (routing === 'straight') {
    return {
      d: `M ${x1} ${y1} L ${x2} ${y2}`,
      labelX: (x1 + x2) / 2,
      labelY: (y1 + y2) / 2,
    };
  }
  if (routing === 'elbow') {
    const horizontalStart = startAnchor === 'left' || startAnchor === 'right';
    const horizontalEnd = endAnchor === 'left' || endAnchor === 'right';
    if (horizontalStart && horizontalEnd) {
      const mx = (x1 + x2) / 2;
      return {
        d: `M ${x1} ${y1} L ${mx} ${y1} L ${mx} ${y2} L ${x2} ${y2}`,
        labelX: mx,
        labelY: (y1 + y2) / 2,
      };
    }
    const my = (y1 + y2) / 2;
    return {
      d: `M ${x1} ${y1} L ${x1} ${my} L ${x2} ${my} L ${x2} ${y2}`,
      labelX: (x1 + x2) / 2,
      labelY: my,
    };
  }
  const dx = Math.abs(x2 - x1);
  const dy = Math.abs(y2 - y1);
  const handle = Math.max(36, Math.min(140, Math.hypot(dx, dy) * 0.42));
  const dirVec = (anchor: BoardAnchorSide): BoardPoint => {
    switch (anchor) {
      case 'top': return { x: 0, y: -1 };
      case 'bottom': return { x: 0, y: 1 };
      case 'left': return { x: -1, y: 0 };
      case 'right': return { x: 1, y: 0 };
      default: return Math.abs(x2 - x1) >= Math.abs(y2 - y1)
        ? { x: x2 >= x1 ? 1 : -1, y: 0 }
        : { x: 0, y: y2 >= y1 ? 1 : -1 };
    }
  };
  const v1 = dirVec(startAnchor);
  const v2 = dirVec(endAnchor);
  const c1x = x1 + v1.x * handle;
  const c1y = y1 + v1.y * handle;
  const c2x = x2 + v2.x * handle;
  const c2y = y2 + v2.y * handle;
  return {
    d: `M ${x1} ${y1} C ${c1x} ${c1y}, ${c2x} ${c2y}, ${x2} ${y2}`,
    labelX: 0.125 * x1 + 0.375 * c1x + 0.375 * c2x + 0.125 * x2,
    labelY: 0.125 * y1 + 0.375 * c1y + 0.375 * c2y + 0.125 * y2,
  };
}

export function smoothStrokePath(points: BoardPoint[]): string {
  if (points.length === 0) return '';
  if (points.length === 1) {
    const p = points[0];
    return `M ${p.x.toFixed(1)} ${p.y.toFixed(1)} L ${(p.x + 0.1).toFixed(1)} ${(p.y + 0.1).toFixed(1)}`;
  }
  if (points.length === 2) {
    return `M ${points[0].x.toFixed(1)} ${points[0].y.toFixed(1)} L ${points[1].x.toFixed(1)} ${points[1].y.toFixed(1)}`;
  }
  let d = `M ${points[0].x.toFixed(1)} ${points[0].y.toFixed(1)}`;
  for (let i = 1; i < points.length - 1; i += 1) {
    const mx = (points[i].x + points[i + 1].x) * 0.5;
    const my = (points[i].y + points[i + 1].y) * 0.5;
    d += ` Q ${points[i].x.toFixed(1)} ${points[i].y.toFixed(1)} ${mx.toFixed(1)} ${my.toFixed(1)}`;
  }
  const last = points[points.length - 1];
  d += ` L ${last.x.toFixed(1)} ${last.y.toFixed(1)}`;
  return d;
}

export function distToSegment(px: number, py: number, x1: number, y1: number, x2: number, y2: number): number {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const lenSq = dx * dx + dy * dy;
  if (lenSq <= 0.0001) return Math.hypot(px - x1, py - y1);
  const t = Math.max(0, Math.min(1, ((px - x1) * dx + (py - y1) * dy) / lenSq));
  return Math.hypot(px - (x1 + t * dx), py - (y1 + t * dy));
}

export function hitTestBoardElement(
  el: BoardElement,
  point: BoardPoint,
  allElements: BoardElement[] = [],
  tolerance = 10
): boolean {
  if (el.kind === 'arrow' || el.kind === 'line') {
    const { x1, y1, x2, y2 } = resolveArrowEndpoints(el, allElements);
    return distToSegment(point.x, point.y, x1, y1, x2, y2) <= tolerance + el.style.strokeWidth;
  }
  if (el.kind === 'stroke') {
    for (let i = 0; i < el.points.length - 1; i += 1) {
      const a = el.points[i];
      const b = el.points[i + 1];
      if (distToSegment(point.x, point.y, a.x, a.y, b.x, b.y) <= tolerance + el.style.strokeWidth) {
        return true;
      }
    }
    return false;
  }
  const b = getElementBounds(el, allElements);
  return (
    point.x >= b.x - 4 &&
    point.x <= b.x + b.width + 4 &&
    point.y >= b.y - 4 &&
    point.y <= b.y + b.height + 4
  );
}

export function rectsIntersect(a: BoardBounds, b: BoardBounds): boolean {
  return (
    a.x <= b.x + b.width &&
    a.x + a.width >= b.x &&
    a.y <= b.y + b.height &&
    a.y + a.height >= b.y
  );
}

export function selectElementsInMarquee(
  elements: BoardElement[],
  marquee: BoardBounds
): string[] {
  return elements
    .filter((el) => rectsIntersect(getElementBounds(el, elements), marquee))
    .map((el) => el.id);
}

// Undo / Redo history helpers
export function createBoardHistory(initial: BoardElement[]): BoardHistoryState {
  return { past: [], present: initial, future: [] };
}

export function commitBoardHistory(history: BoardHistoryState, next: BoardElement[], maxDepth = 60): BoardHistoryState {
  const past = [...history.past, history.present].slice(-maxDepth);
  return { past, present: next, future: [] };
}

export function undoBoardHistory(history: BoardHistoryState): BoardHistoryState {
  if (history.past.length === 0) return history;
  const previous = history.past[history.past.length - 1];
  return {
    past: history.past.slice(0, -1),
    present: previous,
    future: [history.present, ...history.future],
  };
}

export function redoBoardHistory(history: BoardHistoryState): BoardHistoryState {
  if (history.future.length === 0) return history;
  const next = history.future[0];
  return {
    past: [...history.past, history.present],
    present: next,
    future: history.future.slice(1),
  };
}

// Label helper
export function getElementDisplayTitle(el: BoardElement): string {
  if (el.kind === 'browser') return el.title || el.url || 'Browser Frame';
  if (el.kind === 'frame') return el.title || 'Frame';
  if (el.kind === 'shape') return el.text?.trim() || `${el.shape.replace('-', ' ')} shape`;
  if (el.kind === 'sticky') {
    const firstLine = (el.text || '').split('\n')[0]?.trim();
    return firstLine ? firstLine.slice(0, 48) : 'Sticky note';
  }
  if (el.kind === 'text') return el.text?.trim().slice(0, 48) || 'Text';
  if (el.kind === 'arrow') return el.label?.trim() || 'Arrow connector';
  if (el.kind === 'line') return el.label?.trim() || 'Line';
  if (el.kind === 'stroke') return el.highlighter ? 'Highlight stroke' : 'Freehand stroke';
  return 'Element';
}

export function buildBoardElementReference(
  board: AgoraBoardRecord,
  el: BoardElement
): BoardElementReference {
  const all = board.elements;
  const connectedTo: string[] = [];
  const connectedFrom: string[] = [];
  for (const other of all) {
    if (other.kind !== 'arrow' && other.kind !== 'line') continue;
    if (other.startBinding?.elementId === el.id && other.endBinding?.elementId) {
      const dst = all.find((x) => x.id === other.endBinding?.elementId);
      if (dst) connectedTo.push(getElementDisplayTitle(dst));
    }
    if (other.endBinding?.elementId === el.id && other.startBinding?.elementId) {
      const src = all.find((x) => x.id === other.startBinding?.elementId);
      if (src) connectedFrom.push(getElementDisplayTitle(src));
    }
  }
  const shortId = el.id.slice(-6);
  const title = getElementDisplayTitle(el);
  const bounds = getElementBounds(el, all);
  const text =
    el.kind === 'shape' || el.kind === 'sticky' || el.kind === 'text'
      ? el.text
      : el.kind === 'arrow' || el.kind === 'line'
        ? el.label
        : undefined;

  return {
    id: `${board.id}:${el.id}`,
    boardId: board.id,
    boardName: board.name,
    elementId: el.id,
    elementKind: el.kind,
    ...(el.kind === 'shape' ? { shape: el.shape } : {}),
    handle: `el:${shortId}`,
    title,
    ...(text ? { text: text.slice(0, 400) } : {}),
    x: Math.round(bounds.x),
    y: Math.round(bounds.y),
    width: Math.round(bounds.width),
    height: Math.round(bounds.height),
    ...(el.kind === 'browser' ? { url: el.url } : {}),
    color: el.style.stroke,
    ...(connectedTo.length ? { connectedTo } : {}),
    ...(connectedFrom.length ? { connectedFrom } : {}),
  };
}

export function serializeBoardSummaryForAgent(board: AgoraBoardRecord): string {
  const nodes = board.elements.filter((e) => e.kind !== 'stroke');
  if (nodes.length === 0) return `Board "${board.name}" (${board.id}) is currently empty.`;
  const lines = [
    `Active Collaborate Board: "${board.name}" (id=${board.id}, ${nodes.length} structured elements):`,
  ];
  for (const el of nodes.slice(0, 60)) {
    const title = getElementDisplayTitle(el).replace(/\n/g, ' ');
    if (el.kind === 'arrow' || el.kind === 'line') {
      const from = el.startBinding?.elementId || 'free';
      const to = el.endBinding?.elementId || 'free';
      lines.push(`- [${el.kind}] id=${el.id} from=${from} to=${to}${el.label ? ` label="${el.label}"` : ''}`);
    } else if (el.kind === 'browser') {
      lines.push(`- [browser] id=${el.id} title="${title}" url="${el.url}" at (${Math.round(el.x)},${Math.round(el.y)}) ${Math.round(el.width)}x${Math.round(el.height)}`);
    } else {
      lines.push(`- [${el.kind}${el.kind === 'shape' ? `:${el.shape}` : ''}] id=${el.id} label="${title}" at (${Math.round(el.x)},${Math.round(el.y)}) ${Math.round(el.width)}x${Math.round(el.height)}`);
    }
  }
  return lines.join('\n');
}

// Element factory helpers
export function createShapeElement(
  shape: BoardShapeKind,
  x: number,
  y: number,
  width = 168,
  height = 84,
  text = '',
  style: Partial<BoardElementStyle> = {},
  zIndex = 1,
  id?: string
): BoardShapeElement {
  const now = Date.now();
  return {
    id: id || makeBoardId('shp'),
    kind: 'shape',
    shape,
    x,
    y,
    width: Math.max(24, width),
    height: Math.max(24, height),
    zIndex,
    text,
    style: { ...DEFAULT_BOARD_STYLE, ...style },
    createdAt: now,
    updatedAt: now,
  };
}

export function createStickyElement(
  x: number,
  y: number,
  text = '',
  toneIndex = 0,
  zIndex = 1,
  id?: string
): BoardStickyElement {
  const tone = BOARD_STICKY_TONES[toneIndex % BOARD_STICKY_TONES.length];
  const now = Date.now();
  return {
    id: id || makeBoardId('stk'),
    kind: 'sticky',
    x,
    y,
    width: 210,
    height: 148,
    zIndex,
    text,
    colorTone: tone.label,
    style: {
      ...DEFAULT_BOARD_STYLE,
      stroke: tone.border,
      fill: tone.bg,
      fillStyle: 'solid',
      fontSize: 13,
      textAlign: 'left',
    },
    createdAt: now,
    updatedAt: now,
  };
}

export function createTextElement(
  x: number,
  y: number,
  text = 'Note',
  style: Partial<BoardElementStyle> = {},
  zIndex = 1,
  id?: string
): BoardTextElement {
  const now = Date.now();
  return {
    id: id || makeBoardId('txt'),
    kind: 'text',
    x,
    y,
    width: 180,
    height: 40,
    zIndex,
    text,
    style: {
      ...DEFAULT_BOARD_STYLE,
      fill: 'transparent',
      fillStyle: 'none',
      strokeWidth: 0,
      fontSize: 16,
      textAlign: 'left',
      ...style,
    },
    createdAt: now,
    updatedAt: now,
  };
}

export function createFrameElement(
  x: number,
  y: number,
  width = 480,
  height = 320,
  title = 'Section Frame',
  zIndex = 0,
  id?: string
): BoardFrameElement {
  const now = Date.now();
  return {
    id: id || makeBoardId('frm'),
    kind: 'frame',
    x,
    y,
    width: Math.max(180, width),
    height: Math.max(120, height),
    zIndex,
    title,
    style: {
      ...DEFAULT_BOARD_STYLE,
      stroke: 'rgba(148, 163, 184, 0.45)',
      fill: 'rgba(255, 255, 255, 0.02)',
      fillStyle: 'translucent',
      strokeWidth: 1.5,
      strokeStyle: 'dashed',
      fontSize: 12,
      textAlign: 'left',
    },
    createdAt: now,
    updatedAt: now,
  };
}

export function createBrowserElement(
  x: number,
  y: number,
  url = 'https://example.com',
  title = 'Shared Browser',
  zIndex = 2,
  sessionId?: string | null,
  id?: string
): BoardBrowserElement {
  const now = Date.now();
  return {
    id: id || makeBoardId('brw'),
    kind: 'browser',
    x,
    y,
    width: 560,
    height: 420,
    zIndex,
    title,
    url,
    sessionId: sessionId || null,
    minimized: false,
    style: {
      ...DEFAULT_BOARD_STYLE,
      stroke: 'rgba(56, 189, 248, 0.5)',
      fill: 'rgba(8, 13, 25, 0.9)',
      fillStyle: 'solid',
      strokeWidth: 1.5,
      textAlign: 'left',
    },
    createdAt: now,
    updatedAt: now,
  };
}

export function createArrowElement(
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  opts: {
    id?: string;
    kind?: 'arrow' | 'line';
    label?: string;
    routing?: BoardArrowRouting;
    startHead?: BoardArrowHead;
    endHead?: BoardArrowHead;
    startBinding?: BoardArrowBinding | null;
    endBinding?: BoardArrowBinding | null;
    style?: Partial<BoardElementStyle>;
    zIndex?: number;
  } = {}
): BoardArrowElement {
  const now = Date.now();
  const isLine = opts.kind === 'line';
  return {
    id: opts.id || makeBoardId(isLine ? 'lin' : 'arr'),
    kind: isLine ? 'line' : 'arrow',
    x: Math.min(x1, x2),
    y: Math.min(y1, y2),
    width: Math.max(8, Math.abs(x2 - x1)),
    height: Math.max(8, Math.abs(y2 - y1)),
    x1,
    y1,
    x2,
    y2,
    label: opts.label || '',
    routing: opts.routing || 'curved',
    startHead: opts.startHead || 'none',
    endHead: opts.endHead ?? (isLine ? 'none' : 'arrow'),
    startBinding: opts.startBinding || null,
    endBinding: opts.endBinding || null,
    zIndex: opts.zIndex ?? 3,
    style: {
      ...DEFAULT_BOARD_STYLE,
      stroke: '#CBD5E1',
      fill: 'transparent',
      fillStyle: 'none',
      strokeWidth: 2,
      ...opts.style,
    },
    createdAt: now,
    updatedAt: now,
  };
}

export function createStrokeElement(
  points: BoardPoint[],
  opts: { highlighter?: boolean; style?: Partial<BoardElementStyle>; zIndex?: number } = {}
): BoardStrokeElement {
  const now = Date.now();
  const xs = points.map((p) => p.x);
  const ys = points.map((p) => p.y);
  const minX = xs.length ? Math.min(...xs) : 0;
  const minY = ys.length ? Math.min(...ys) : 0;
  const maxX = xs.length ? Math.max(...xs) : 0;
  const maxY = ys.length ? Math.max(...ys) : 0;
  return {
    id: makeBoardId('str'),
    kind: 'stroke',
    x: minX,
    y: minY,
    width: Math.max(4, maxX - minX),
    height: Math.max(4, maxY - minY),
    points,
    highlighter: Boolean(opts.highlighter),
    zIndex: opts.zIndex ?? 4,
    style: {
      ...DEFAULT_BOARD_STYLE,
      stroke: opts.highlighter ? '#FBBF24' : '#F1F5F9',
      strokeWidth: opts.highlighter ? 14 : 2.5,
      opacity: opts.highlighter ? 0.35 : 1,
      fill: 'transparent',
      fillStyle: 'none',
      ...opts.style,
    },
    createdAt: now,
    updatedAt: now,
  };
}

// Auto-layout flowchart generator (supports LR or TB + optional explicit positions)
export function buildFlowchartElements(
  nodes: BoardFlowchartNodeSpec[],
  edges: BoardFlowchartEdgeSpec[],
  opts: {
    direction?: 'LR' | 'TB';
    originX?: number;
    originY?: number;
    baseZ?: number;
    frameTitle?: string;
  } = {}
): BoardElement[] {
  const direction = opts.direction || 'LR';
  const originX = opts.originX ?? 120;
  const originY = opts.originY ?? 140;
  const baseZ = opts.baseZ ?? 1;

  // Compute topological depth for each node if layer/column not specified
  const inDegree = new Map<string, number>();
  const children = new Map<string, string[]>();
  for (const n of nodes) {
    inDegree.set(n.id, 0);
    children.set(n.id, []);
  }
  for (const e of edges) {
    if (inDegree.has(e.to) && children.has(e.from)) {
      inDegree.set(e.to, (inDegree.get(e.to) || 0) + 1);
      children.get(e.from)!.push(e.to);
    }
  }
  const layerByNode = new Map<string, number>();
  const queue: string[] = [];
  for (const n of nodes) {
    const explicit = n.layer ?? n.column;
    if (typeof explicit === 'number' && Number.isFinite(explicit)) {
      layerByNode.set(n.id, explicit);
    } else if ((inDegree.get(n.id) || 0) === 0) {
      layerByNode.set(n.id, 0);
      queue.push(n.id);
    }
  }
  let guard = 0;
  while (queue.length > 0 && guard < 200) {
    guard += 1;
    const id = queue.shift()!;
    const layer = layerByNode.get(id) || 0;
    for (const nextId of children.get(id) || []) {
      const nextLayer = Math.max(layerByNode.get(nextId) ?? 0, layer + 1);
      layerByNode.set(nextId, nextLayer);
      inDegree.set(nextId, (inDegree.get(nextId) || 1) - 1);
      if ((inDegree.get(nextId) || 0) <= 0) {
        queue.push(nextId);
      }
    }
  }
  for (const n of nodes) {
    if (!layerByNode.has(n.id)) layerByNode.set(n.id, 0);
  }

  const buckets = new Map<number, BoardFlowchartNodeSpec[]>();
  for (const n of nodes) {
    const layer = layerByNode.get(n.id) || 0;
    if (!buckets.has(layer)) buckets.set(layer, []);
    buckets.get(layer)!.push(n);
  }

  const createdNodes: BoardElement[] = [];
  const idMap = new Map<string, BoardElement>();
  const sortedLayers = Array.from(buckets.keys()).sort((a, b) => a - b);

  const xStep = 260;
  const yStep = 148;

  for (const layer of sortedLayers) {
    const list = buckets.get(layer) || [];
    list.forEach((spec, idx) => {
      const row = typeof spec.row === 'number' ? spec.row : idx;
      const w = spec.width ?? (spec.shape === 'sticky' ? 200 : spec.shape === 'browser' ? 520 : spec.shape === 'diamond' ? 156 : 186);
      const h = spec.height ?? (spec.shape === 'sticky' ? 132 : spec.shape === 'browser' ? 360 : spec.shape === 'diamond' ? 104 : 78);
      const x = typeof spec.x === 'number'
        ? spec.x
        : direction === 'LR'
          ? originX + layer * xStep
          : originX + row * xStep;
      const y = typeof spec.y === 'number'
        ? spec.y
        : direction === 'LR'
          ? originY + row * yStep
          : originY + layer * yStep;

      const elId = makeBoardId('shp');
      let el: BoardElement;
      if (spec.shape === 'sticky') {
        el = createStickyElement(x, y, spec.label, idx, baseZ + 1, elId);
      } else if (spec.shape === 'browser') {
        el = createBrowserElement(x, y, spec.url || 'https://example.com', spec.label, baseZ + 1, null, elId);
      } else if (spec.shape === 'frame') {
        el = createFrameElement(x, y, w, h, spec.label, baseZ, elId);
      } else {
        const shapeKind: BoardShapeKind = (spec.shape as BoardShapeKind) || 'round-rect';
        el = createShapeElement(
          shapeKind,
          x,
          y,
          w,
          h,
          spec.label,
          {
            ...(spec.color ? { stroke: spec.color } : { stroke: '#94A3B8' }),
            ...(spec.fill ? { fill: spec.fill, fillStyle: 'translucent' } : {}),
          },
          baseZ + 1,
          elId
        );
      }
      createdNodes.push(el);
      idMap.set(spec.id, el);
    });
  }

  const createdEdges: BoardElement[] = [];
  for (const edge of edges) {
    const src = idMap.get(edge.from);
    const dst = idMap.get(edge.to);
    if (!src || !dst) continue;
    const auto = chooseAutoAnchors(src, dst);
    const p1 = getShapeAnchorPoint(src, auto.start);
    const p2 = getShapeAnchorPoint(dst, auto.end);
    createdEdges.push(
      createArrowElement(p1.x, p1.y, p2.x, p2.y, {
        label: edge.label,
        routing: edge.routing || 'curved',
        startBinding: { elementId: src.id, anchor: auto.start },
        endBinding: { elementId: dst.id, anchor: auto.end },
        style: {
          stroke: edge.dashed ? '#818CF8' : '#CBD5E1',
          strokeStyle: edge.dashed ? 'dashed' : 'solid',
        },
        zIndex: baseZ + 3,
      })
    );
  }

  const result: BoardElement[] = [];
  if (opts.frameTitle && createdNodes.length > 0) {
    const b = getSelectionBounds(createdNodes, createdNodes);
    if (b) {
      result.push(
        createFrameElement(b.x - 44, b.y - 58, b.width + 88, b.height + 98, opts.frameTitle, baseZ)
      );
    }
  }
  result.push(...createdNodes, ...createdEdges);
  return result;
}

// Parse ```atax-board-ops fenced blocks emitted by AI agents in Agora chat
export function parseBoardOpsFromText(rawText: string): {
  cleanedText: string;
  payloads: BoardOpsPayload[];
} {
  const text = String(rawText || '');
  const payloads: BoardOpsPayload[] = [];
  const regex = /```atax-board-ops\s*\n([\s\S]*?)```/gi;
  const cleanedText = text.replace(regex, (fullMatch, jsonBody: string) => {
    try {
      const parsed = JSON.parse(String(jsonBody || '').trim()) as unknown;
      if (!parsed || typeof parsed !== 'object') return fullMatch;
      const obj = parsed as { summary?: unknown; boardName?: unknown; ops?: unknown };
      const rawOps = Array.isArray(obj.ops) ? obj.ops : [];
      const validOps = rawOps.filter(
        (item): item is BoardOp =>
          Boolean(item && typeof item === 'object' && typeof (item as BoardOp).op === 'string')
      );
      if (validOps.length === 0) return fullMatch;
      payloads.push({
        ...(typeof obj.summary === 'string' ? { summary: obj.summary.trim() } : {}),
        ...(typeof obj.boardName === 'string' ? { boardName: obj.boardName.trim() } : {}),
        ops: validOps,
      });
      return '';
    } catch {
      return fullMatch;
    }
  }).trim();

  return { cleanedText, payloads };
}

export function applyBoardOps(
  elements: BoardElement[],
  ops: BoardOp[]
): { elements: BoardElement[]; appliedCount: number; summaryLines: string[] } {
  let next = [...elements];
  const summaryLines: string[] = [];
  let appliedCount = 0;
  let maxZ = next.reduce((acc, el) => Math.max(acc, el.zIndex || 0), 0);

  const findElIndex = (targetId?: string) => {
    if (!targetId) return -1;
    const exact = next.findIndex((e) => e.id === targetId);
    if (exact >= 0) return exact;
    return next.findIndex((e) => e.id.endsWith(targetId) || (e.kind === 'shape' && e.text.toLowerCase() === targetId.toLowerCase()));
  };

  for (const op of ops) {
    if (op.op === 'clear') {
      next = [];
      appliedCount += 1;
      summaryLines.push('Cleared board elements');
      continue;
    }

    if (op.op === 'create' && op.element) {
      maxZ += 1;
      const spec = op.element;
      const x = Number.isFinite(spec.x) ? Number(spec.x) : 160 + (appliedCount % 5) * 48;
      const y = Number.isFinite(spec.y) ? Number(spec.y) : 140 + (appliedCount % 5) * 38;
      const w = Number.isFinite(spec.width) ? Number(spec.width) : 180;
      const h = Number.isFinite(spec.height) ? Number(spec.height) : 84;
      const kind = spec.kind || 'shape';
      if (kind === 'sticky') {
        next.push(createStickyElement(x, y, String((spec as BoardStickyElement).text || ''), appliedCount, maxZ, spec.id));
      } else if (kind === 'text') {
        next.push(createTextElement(x, y, String((spec as BoardTextElement).text || 'Note'), spec.style || {}, maxZ, spec.id));
      } else if (kind === 'frame') {
        next.push(createFrameElement(x, y, w, h, String((spec as BoardFrameElement).title || 'Frame'), 0, spec.id));
      } else if (kind === 'browser') {
        const b = spec as BoardBrowserElement;
        next.push(createBrowserElement(x, y, b.url || 'https://example.com', b.title || 'Shared Browser', maxZ, b.sessionId, spec.id));
      } else {
        const s = spec as BoardShapeElement;
        next.push(createShapeElement(s.shape || 'round-rect', x, y, w, h, s.text || '', s.style || {}, maxZ, spec.id));
      }
      appliedCount += 1;
      summaryLines.push(`Created ${kind}`);
      continue;
    }

    if (op.op === 'update' && op.id && op.patch) {
      const idx = findElIndex(op.id);
      if (idx >= 0) {
        const curr = next[idx];
        const mergedStyle = op.patch.style ? { ...curr.style, ...op.patch.style } : curr.style;
        next[idx] = {
          ...curr,
          ...op.patch,
          id: curr.id,
          kind: curr.kind,
          style: mergedStyle,
          updatedAt: Date.now(),
        } as BoardElement;
        appliedCount += 1;
        summaryLines.push(`Updated ${getElementDisplayTitle(next[idx])}`);
      }
      continue;
    }

    if (op.op === 'delete' && op.id) {
      const idx = findElIndex(op.id);
      if (idx >= 0) {
        const removed = next[idx];
        next = next.filter(
          (e) =>
            e.id !== removed.id &&
            !(
              (e.kind === 'arrow' || e.kind === 'line') &&
              (e.startBinding?.elementId === removed.id || e.endBinding?.elementId === removed.id)
            )
        );
        appliedCount += 1;
        summaryLines.push(`Deleted ${getElementDisplayTitle(removed)}`);
      }
      continue;
    }

    if (op.op === 'connect' && op.from && op.to) {
      const srcIdx = findElIndex(op.from);
      const dstIdx = findElIndex(op.to);
      if (srcIdx >= 0 && dstIdx >= 0) {
        const src = next[srcIdx];
        const dst = next[dstIdx];
        const auto = chooseAutoAnchors(src, dst);
        const p1 = getShapeAnchorPoint(src, auto.start);
        const p2 = getShapeAnchorPoint(dst, auto.end);
        maxZ += 1;
        next.push(
          createArrowElement(p1.x, p1.y, p2.x, p2.y, {
            label: op.label,
            routing: op.routing || 'curved',
            startBinding: { elementId: src.id, anchor: auto.start },
            endBinding: { elementId: dst.id, anchor: auto.end },
            zIndex: maxZ,
          })
        );
        appliedCount += 1;
        summaryLines.push(`Connected ${getElementDisplayTitle(src)} → ${getElementDisplayTitle(dst)}`);
      }
      continue;
    }

    if ((op.op === 'create_flowchart' || op.op === 'create_map') && Array.isArray(op.nodes) && op.nodes.length > 0) {
      const existingBounds = getSelectionBounds(next, next);
      const ox = op.originX ?? (existingBounds ? existingBounds.x : 120);
      const oy = op.originY ?? (existingBounds ? existingBounds.y + existingBounds.height + 120 : 120);
      const built = buildFlowchartElements(op.nodes, Array.isArray(op.edges) ? op.edges : [], {
        direction: op.direction || (op.op === 'create_map' ? 'LR' : 'LR'),
        originX: ox,
        originY: oy,
        baseZ: maxZ + 1,
        frameTitle: op.title,
      });
      maxZ += built.length + 4;
      next.push(...built);
      appliedCount += 1;
      summaryLines.push(`${op.op === 'create_map' ? 'Created map' : 'Created flowchart'}: ${op.title || `${op.nodes.length} nodes`}`);
    }
  }

  return { elements: next, appliedCount, summaryLines };
}

export function createBlankBoard(channelId: string, name = 'Main Board'): AgoraBoardRecord {
  const now = Date.now();
  return {
    id: makeBoardId('brd'),
    channelId,
    name,
    elements: [],
    viewport: { x: 0, y: 0, zoom: 1 },
    gridVisible: true,
    snapToGrid: false,
    createdAt: now,
    updatedAt: now,
  };
}

export function createBlueprintElements(blueprint: BoardBlueprintId, baseOriginX = 120, baseOriginY = 120): BoardElement[] {
  switch (blueprint) {
    case 'architecture':
      return buildFlowchartElements(
        [
          { id: 'client', label: 'Client Workspace', shape: 'round-rect', color: '#38BDF8', fill: 'rgba(56,189,248,0.14)' },
          { id: 'edge', label: 'API Gateway', shape: 'hexagon', color: '#818CF8', fill: 'rgba(129,140,248,0.14)' },
          { id: 'agent', label: 'Worker Agent', shape: 'round-rect', color: '#34D399', fill: 'rgba(52,211,153,0.14)' },
          { id: 'queue', label: 'Task Ledger', shape: 'parallelogram', color: '#FBBF24', fill: 'rgba(251,191,36,0.14)' },
          { id: 'db', label: 'Canonical DB', shape: 'cylinder', color: '#C084FC', fill: 'rgba(192,132,252,0.14)' },
        ],
        [
          { from: 'client', to: 'edge', label: 'RPC' },
          { from: 'edge', to: 'agent', label: 'dispatch' },
          { from: 'edge', to: 'queue', label: 'claim' },
          { from: 'agent', to: 'db', label: 'evidence' },
          { from: 'queue', to: 'db', label: 'sync', dashed: true },
        ],
        { direction: 'LR', originX: baseOriginX, originY: baseOriginY, frameTitle: 'System Architecture Map' }
      );
    case 'agent-flow':
      return buildFlowchartElements(
        [
          { id: 'start', label: 'User Goal', shape: 'ellipse', color: '#38BDF8', fill: 'rgba(56,189,248,0.16)' },
          { id: 'plan', label: 'Decompose Plan', shape: 'round-rect', color: '#818CF8', fill: 'rgba(129,140,248,0.14)' },
          { id: 'gate', label: 'Review?', shape: 'diamond', color: '#FBBF24', fill: 'rgba(251,191,36,0.14)' },
          { id: 'exec', label: 'Execute Tasks', shape: 'round-rect', color: '#34D399', fill: 'rgba(52,211,153,0.14)' },
          { id: 'revise', label: 'Refine Scope', shape: 'sticky', color: '#FB7185' },
          { id: 'done', label: 'Verified Output', shape: 'ellipse', color: '#34D399', fill: 'rgba(52,211,153,0.2)' },
        ],
        [
          { from: 'start', to: 'plan' },
          { from: 'plan', to: 'gate' },
          { from: 'gate', to: 'exec', label: 'approved' },
          { from: 'gate', to: 'revise', label: 'adjust', dashed: true },
          { from: 'revise', to: 'plan', dashed: true },
          { from: 'exec', to: 'done' },
        ],
        { direction: 'LR', originX: baseOriginX, originY: baseOriginY, frameTitle: 'Agent Planning Flow' }
      );
    case 'mind-map':
      return buildFlowchartElements(
        [
          { id: 'core', label: 'Core Objective', shape: 'cloud', x: baseOriginX + 260, y: baseOriginY + 120, width: 200, height: 108, color: '#818CF8', fill: 'rgba(129,140,248,0.18)' },
          { id: 'a', label: 'Research & Signals', shape: 'sticky', x: baseOriginX + 10, y: baseOriginY + 20 },
          { id: 'b', label: 'Design & Flows', shape: 'sticky', x: baseOriginX + 540, y: baseOriginY + 20 },
          { id: 'c', label: 'Execution Track', shape: 'sticky', x: baseOriginX + 10, y: baseOriginY + 230 },
          { id: 'd', label: 'Verification & QA', shape: 'sticky', x: baseOriginX + 540, y: baseOriginY + 230 },
        ],
        [
          { from: 'core', to: 'a' },
          { from: 'core', to: 'b' },
          { from: 'core', to: 'c' },
          { from: 'core', to: 'd' },
        ],
        { originX: baseOriginX, originY: baseOriginY, frameTitle: 'Concept Mind Map' }
      );
    case 'sprint-board':
      return [
        createFrameElement(baseOriginX, baseOriginY, 270, 360, 'Backlog', 0),
        createFrameElement(baseOriginX + 300, baseOriginY, 270, 360, 'In Progress', 0),
        createFrameElement(baseOriginX + 600, baseOriginY, 270, 360, 'Review', 0),
        createStickyElement(baseOriginX + 30, baseOriginY + 54, 'Define board element schema', 1, 2),
        createStickyElement(baseOriginX + 30, baseOriginY + 214, 'Attach live browser sessions', 4, 2),
        createStickyElement(baseOriginX + 330, baseOriginY + 54, 'Build drag-to-chat references', 0, 2),
        createStickyElement(baseOriginX + 630, baseOriginY + 54, 'Verify flowchart auto-layout', 2, 2),
      ];
  }
}

// Local persistence per Agora channel (1:1 worker DM or Group Chat)
export function loadChannelBoards(channelId: string): AgoraBoardRecord[] {
  if (typeof window === 'undefined' || !channelId) return [];
  try {
    const raw = window.localStorage.getItem(`${BOARD_STORAGE_PREFIX}${channelId}`);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as AgoraBoardRecord[]) : [];
  } catch {
    return [];
  }
}

export function saveChannelBoards(channelId: string, boards: AgoraBoardRecord[]): void {
  if (typeof window === 'undefined' || !channelId) return;
  try {
    window.localStorage.setItem(`${BOARD_STORAGE_PREFIX}${channelId}`, JSON.stringify(boards));
  } catch {
    // Ignore storage quota issues
  }
}

export function loadActiveBoardId(channelId: string): string | null {
  if (typeof window === 'undefined' || !channelId) return null;
  try {
    return window.localStorage.getItem(`${ACTIVE_BOARD_PREFIX}${channelId}`);
  } catch {
    return null;
  }
}

export function saveActiveBoardId(channelId: string, boardId: string): void {
  if (typeof window === 'undefined' || !channelId) return;
  try {
    window.localStorage.setItem(`${ACTIVE_BOARD_PREFIX}${channelId}`, boardId);
  } catch {
    // Ignore storage errors
  }
}

export function loadMiniChatWidgetState(): MiniChatWidgetState {
  const fallback: MiniChatWidgetState = { x: 14, y: 14, size: 'compact' };
  if (typeof window === 'undefined') return fallback;
  try {
    const raw = window.localStorage.getItem(MINI_CHAT_STORAGE_KEY);
    if (!raw) return fallback;
    const parsed = JSON.parse(raw) as Partial<MiniChatWidgetState>;
    const size =
      parsed.size === 'minimized' || parsed.size === 'compact' || parsed.size === 'medium' || parsed.size === 'large'
        ? parsed.size
        : 'compact';
    return {
      x: Number.isFinite(parsed.x) ? Number(parsed.x) : 14,
      y: Number.isFinite(parsed.y) ? Number(parsed.y) : 14,
      size,
    };
  } catch {
    return fallback;
  }
}

export function saveMiniChatWidgetState(state: MiniChatWidgetState): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(MINI_CHAT_STORAGE_KEY, JSON.stringify(state));
  } catch {
    // Ignore storage errors
  }
}

export function exportBoardToSvg(board: AgoraBoardRecord): string {
  const b = getSelectionBounds(board.elements, board.elements) || { x: 0, y: 0, width: 800, height: 600 };
  const pad = 48;
  const vx = b.x - pad;
  const vy = b.y - pad;
  const vw = Math.max(200, b.width + pad * 2);
  const vh = Math.max(200, b.height + pad * 2);

  const escapeXml = (s: string) =>
    String(s || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');

  const parts: string[] = [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${vx} ${vy} ${vw} ${vh}" width="${vw}" height="${vh}">`,
    `<rect x="${vx}" y="${vy}" width="${vw}" height="${vh}" fill="#0B1020" />`,
  ];

  const sorted = [...board.elements].sort((a, c) => (a.zIndex || 0) - (c.zIndex || 0));
  for (const el of sorted) {
    if (el.kind === 'arrow' || el.kind === 'line') {
      const pts = resolveArrowEndpoints(el, board.elements);
      const { d } = computeArrowSvgPath(pts.x1, pts.y1, pts.x2, pts.y2, el.routing, pts.startAnchor, pts.endAnchor);
      parts.push(`<path d="${d}" fill="none" stroke="${el.style.stroke}" stroke-width="${el.style.strokeWidth}" />`);
    } else if (el.kind === 'stroke') {
      parts.push(`<path d="${smoothStrokePath(el.points)}" fill="none" stroke="${el.style.stroke}" stroke-width="${el.style.strokeWidth}" opacity="${el.style.opacity}" stroke-linecap="round" />`);
    } else {
      const label = escapeXml(getElementDisplayTitle(el));
      parts.push(`<rect x="${el.x}" y="${el.y}" width="${el.width}" height="${el.height}" rx="10" fill="${el.style.fill}" stroke="${el.style.stroke}" stroke-width="${el.style.strokeWidth}" />`);
      parts.push(`<text x="${el.x + el.width / 2}" y="${el.y + el.height / 2}" fill="#F1F5F9" font-family="Plus Jakarta Sans, sans-serif" font-size="13" text-anchor="middle" dominant-baseline="central">${label}</text>`);
    }
  }
  parts.push('</svg>');
  return parts.join('\n');
}
