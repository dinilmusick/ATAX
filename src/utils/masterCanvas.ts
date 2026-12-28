import type { StickyNoteItem } from '../types/substrate';
import { createStickyNote } from './graphAnnotations';

export const MASTER_SCOPE_KEY = 'master:screensaver';
export const MIN_CANVAS_ZOOM = 0.5;
export const MAX_CANVAS_ZOOM = 2.0;
export const DEFAULT_CANVAS_ZOOM = 1.0;

export type MasterCanvasTool =
  | 'select'
  | 'hand'
  | 'sticky'
  | 'draw'
  | 'rect'
  | 'arrow'
  | 'text'
  | 'eraser';

export interface CanvasPoint {
  x: number;
  y: number;
}

export interface CanvasViewport {
  x: number;
  y: number;
  zoom: number;
}

export interface StrokeElement {
  id: string;
  kind: 'stroke';
  points: CanvasPoint[];
  color: string;
  width: number;
  createdAt: number;
}

export interface RectElement {
  id: string;
  kind: 'rect';
  x: number;
  y: number;
  width: number;
  height: number;
  color: string;
  strokeWidth: number;
  label?: string;
  createdAt: number;
}

export interface ArrowElement {
  id: string;
  kind: 'arrow';
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  color: string;
  strokeWidth: number;
  createdAt: number;
}

export interface TextElement {
  id: string;
  kind: 'text';
  x: number;
  y: number;
  text: string;
  color: string;
  fontSize: number;
  createdAt: number;
}

export type CanvasElement = StrokeElement | RectElement | ArrowElement | TextElement;

export interface MasterCanvasPreferences {
  clockFormat: '12h' | '24h';
  showSeconds: boolean;
  showNotifications: boolean;
  showRequestGraph: boolean;
  widgetsLocked: boolean;
  inkColor: string;
  widgetPositions: {
    notifications: CanvasPoint;
    requestGraph: CanvasPoint;
    date: CanvasPoint;
    weather: CanvasPoint;
  };
}

export interface MasterCanvasHistory<T> {
  past: T[];
  present: T;
  future: T[];
}

export const MASTER_INK_SWATCHES: ReadonlyArray<{ label: string; hex: string }> = [
  { label: 'Chalk', hex: '#F1F5F9' },
  { label: 'Silver', hex: '#94A3B8' },
  { label: 'Mist', hex: '#CBD5E1' },
  { label: 'Slate', hex: '#64748B' },
  { label: 'Ash', hex: '#475569' },
  { label: 'White', hex: '#FFFFFF' },
];

export const MONOCHROME_STICKY_TINTS: ReadonlyArray<{ label: string; hex: string }> = [
  { label: 'Ghost', hex: 'rgba(255, 255, 255, 0.05)' },
  { label: 'Frost', hex: 'rgba(255, 255, 255, 0.10)' },
  { label: 'Smoke', hex: 'rgba(226, 232, 240, 0.08)' },
  { label: 'Obsidian', hex: 'rgba(15, 23, 42, 0.24)' },
  { label: 'Mist', hex: 'rgba(241, 245, 249, 0.14)' },
];

export function resolveMonochromeStickyTint(rawColor?: string): string {
  const c = (rawColor || '').trim().toLowerCase();
  const match = MONOCHROME_STICKY_TINTS.find((t) => t.hex.toLowerCase() === c);
  if (match) return match.hex;
  return MONOCHROME_STICKY_TINTS[0].hex;
}

export interface AnalogClockAngles {
  hourDeg: number;
  minuteDeg: number;
  secondDeg: number;
  hours24: number;
  minutes: number;
  seconds: number;
}

export function computeAnalogClockAngles(date: Date): AnalogClockAngles {
  const hours24 = date.getHours();
  const minutes = date.getMinutes();
  const seconds = date.getSeconds();
  const ms = date.getMilliseconds();
  const smoothSec = seconds + ms / 1000;
  const smoothMin = minutes + smoothSec / 60;
  const smoothHr = (hours24 % 12) + smoothMin / 60;
  return {
    hourDeg: Math.round(smoothHr * 30 * 100) / 100,
    minuteDeg: Math.round(smoothMin * 6 * 100) / 100,
    secondDeg: Math.round(smoothSec * 6 * 100) / 100,
    hours24,
    minutes,
    seconds,
  };
}

export const DEFAULT_MASTER_PREFERENCES: MasterCanvasPreferences = {
  clockFormat: '24h',
  showSeconds: false,
  showNotifications: true,
  showRequestGraph: true,
  widgetsLocked: false,
  inkColor: '#F1F5F9',
  widgetPositions: {
    notifications: { x: 24, y: 0 },
    requestGraph: { x: 24, y: 0 },
    date: { x: 0, y: 0 },
    weather: { x: 0, y: 0 },
  },
};

export const MASTER_DRAWINGS_STORAGE_KEY = 'atax.masterCanvas.elements.v1';
export const MASTER_PREFS_STORAGE_KEY = 'atax.masterCanvas.prefs.v1';
export const MASTER_VIEWPORT_STORAGE_KEY = 'atax.masterCanvas.viewport.v1';
export const MASTER_DISMISSED_NOTIFS_STORAGE_KEY = 'atax.masterCanvas.dismissedNotifs.v1';

export function clampCanvasZoom(zoom: number): number {
  if (!Number.isFinite(zoom)) return DEFAULT_CANVAS_ZOOM;
  return Math.round(Math.max(MIN_CANVAS_ZOOM, Math.min(MAX_CANVAS_ZOOM, zoom)) * 100) / 100;
}

export function screenToCanvas(
  screenX: number,
  screenY: number,
  viewport: CanvasViewport,
): CanvasPoint {
  const safeZoom = clampCanvasZoom(viewport.zoom);
  return {
    x: Math.round(((screenX - viewport.x) / safeZoom) * 10) / 10,
    y: Math.round(((screenY - viewport.y) / safeZoom) * 10) / 10,
  };
}

export function canvasToScreen(
  canvasX: number,
  canvasY: number,
  viewport: CanvasViewport,
): CanvasPoint {
  const safeZoom = clampCanvasZoom(viewport.zoom);
  return {
    x: Math.round((canvasX * safeZoom + viewport.x) * 10) / 10,
    y: Math.round((canvasY * safeZoom + viewport.y) * 10) / 10,
  };
}

export function zoomViewportAtPoint(
  viewport: CanvasViewport,
  nextZoomRaw: number,
  anchorScreenX: number,
  anchorScreenY: number,
): CanvasViewport {
  const nextZoom = clampCanvasZoom(nextZoomRaw);
  const canvasPt = screenToCanvas(anchorScreenX, anchorScreenY, viewport);
  return {
    zoom: nextZoom,
    x: Math.round((anchorScreenX - canvasPt.x * nextZoom) * 10) / 10,
    y: Math.round((anchorScreenY - canvasPt.y * nextZoom) * 10) / 10,
  };
}

/**
 * Generates a smooth quadratic Bezier SVG path string from freehand polyline points.
 */
export function pointsToSvgPath(points: CanvasPoint[]): string {
  if (points.length === 0) return '';
  if (points.length === 1) {
    const p = points[0];
    return `M ${p.x} ${p.y} L ${p.x + 0.1} ${p.y + 0.1}`;
  }
  if (points.length === 2) {
    return `M ${points[0].x} ${points[0].y} L ${points[1].x} ${points[1].y}`;
  }
  let d = `M ${points[0].x} ${points[0].y}`;
  for (let i = 1; i < points.length - 1; i += 1) {
    const midX = Math.round(((points[i].x + points[i + 1].x) * 0.5) * 10) / 10;
    const midY = Math.round(((points[i].y + points[i + 1].y) * 0.5) * 10) / 10;
    d += ` Q ${points[i].x} ${points[i].y} ${midX} ${midY}`;
  }
  const last = points[points.length - 1];
  d += ` L ${last.x} ${last.y}`;
  return d;
}

export function distancePointToSegment(
  px: number,
  py: number,
  x1: number,
  y1: number,
  x2: number,
  y2: number,
): number {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const lenSq = dx * dx + dy * dy;
  if (lenSq <= 0.0001) {
    return Math.hypot(px - x1, py - y1);
  }
  const t = Math.max(0, Math.min(1, ((px - x1) * dx + (py - y1) * dy) / lenSq));
  return Math.hypot(px - (x1 + t * dx), py - (y1 + t * dy));
}

export function hitTestCanvasElement(
  el: CanvasElement,
  point: CanvasPoint,
  tolerance = 14,
): boolean {
  if (el.kind === 'stroke') {
    if (el.points.length === 0) return false;
    if (el.points.length === 1) {
      return Math.hypot(point.x - el.points[0].x, point.y - el.points[0].y) <= tolerance + el.width;
    }
    for (let i = 0; i < el.points.length - 1; i += 1) {
      const a = el.points[i];
      const b = el.points[i + 1];
      if (distancePointToSegment(point.x, point.y, a.x, a.y, b.x, b.y) <= tolerance + el.width * 0.5) {
        return true;
      }
    }
    return false;
  }
  if (el.kind === 'rect') {
    const left = Math.min(el.x, el.x + el.width);
    const right = Math.max(el.x, el.x + el.width);
    const top = Math.min(el.y, el.y + el.height);
    const bottom = Math.max(el.y, el.y + el.height);
    const nearLeft = Math.abs(point.x - left) <= tolerance && point.y >= top - tolerance && point.y <= bottom + tolerance;
    const nearRight = Math.abs(point.x - right) <= tolerance && point.y >= top - tolerance && point.y <= bottom + tolerance;
    const nearTop = Math.abs(point.y - top) <= tolerance && point.x >= left - tolerance && point.x <= right + tolerance;
    const nearBottom = Math.abs(point.y - bottom) <= tolerance && point.x >= left - tolerance && point.x <= right + tolerance;
    return nearLeft || nearRight || nearTop || nearBottom;
  }
  if (el.kind === 'arrow') {
    return distancePointToSegment(point.x, point.y, el.x1, el.y1, el.x2, el.y2) <= tolerance;
  }
  const approxWidth = Math.max(60, el.text.length * el.fontSize * 0.62);
  const approxHeight = Math.max(24, el.fontSize * 1.45);
  return (
    point.x >= el.x - 8 &&
    point.x <= el.x + approxWidth + 8 &&
    point.y >= el.y - 8 &&
    point.y <= el.y + approxHeight + 8
  );
}

export function normalizeRectBounds(x1: number, y1: number, x2: number, y2: number): {
  x: number;
  y: number;
  width: number;
  height: number;
} {
  return {
    x: Math.round(Math.min(x1, x2)),
    y: Math.round(Math.min(y1, y2)),
    width: Math.round(Math.abs(x2 - x1)),
    height: Math.round(Math.abs(y2 - y1)),
  };
}

export function createHistory<T>(initial: T): MasterCanvasHistory<T> {
  return { past: [], present: initial, future: [] };
}

export function pushHistory<T>(
  history: MasterCanvasHistory<T>,
  nextPresent: T,
  maxDepth = 40,
): MasterCanvasHistory<T> {
  const nextPast = [...history.past, history.present];
  return {
    past: nextPast.length > maxDepth ? nextPast.slice(nextPast.length - maxDepth) : nextPast,
    present: nextPresent,
    future: [],
  };
}

export function undoHistory<T>(history: MasterCanvasHistory<T>): MasterCanvasHistory<T> {
  if (history.past.length === 0) return history;
  const previous = history.past[history.past.length - 1];
  return {
    past: history.past.slice(0, -1),
    present: previous,
    future: [history.present, ...history.future],
  };
}

export function redoHistory<T>(history: MasterCanvasHistory<T>): MasterCanvasHistory<T> {
  if (history.future.length === 0) return history;
  const next = history.future[0];
  return {
    past: [...history.past, history.present],
    present: next,
    future: history.future.slice(1),
  };
}

export interface FormattedIosClock {
  hours: string;
  minutes: string;
  seconds: string;
  period: 'AM' | 'PM' | null;
  dateLabel: string;
  shortDateLabel: string;
  fullDateLabel: string;
  isoTime: string;
}

const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const MONTHS = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December',
];

export function formatIosClock(
  date: Date,
  format: '12h' | '24h' = '24h',
): FormattedIosClock {
  const rawHours = date.getHours();
  const minutes = String(date.getMinutes()).padStart(2, '0');
  const seconds = String(date.getSeconds()).padStart(2, '0');
  const period: 'AM' | 'PM' | null = format === '12h' ? (rawHours >= 12 ? 'PM' : 'AM') : null;
  const displayHour =
    format === '12h'
      ? String(rawHours % 12 === 0 ? 12 : rawHours % 12)
      : String(rawHours).padStart(2, '0');
  const weekday = WEEKDAYS[date.getDay()];
  const month = MONTHS[date.getMonth()];
  const day = date.getDate();
  const dateLabel = `${weekday}, ${month} ${day}`;
  const shortDateLabel = `${weekday.slice(0, 3).toUpperCase()}, ${month.slice(0, 3).toUpperCase()} ${day}`;
  const fullDateLabel = `${weekday.toUpperCase()}, ${month.toUpperCase()} ${day}`;
  const isoTime = `${String(rawHours).padStart(2, '0')}:${minutes}:${seconds}`;
  return {
    hours: displayHour,
    minutes,
    seconds,
    period,
    dateLabel,
    shortDateLabel,
    fullDateLabel,
    isoTime,
  };
}

export function getStickyNoteMarkdown(note: {
  text: string;
  name?: string;
  noteType?: string;
  rules?: string[];
}): string {
  const rawText = typeof note.text === 'string' ? note.text : '';
  const trimmedText = rawText.trim();
  const hasHeading = /^#{1,3}\s+/m.test(trimmedText);

  if (note.noteType === 'rule_set' && Array.isArray(note.rules) && note.rules.length > 0 && !hasHeading) {
    const heading = note.name?.trim() ? `# ${note.name.trim()}\n` : '';
    const list = note.rules.map((r, i) => `${i + 1}. ${r}`).join('\n');
    return `${heading}${list}`;
  }

  if (trimmedText) {
    if (!hasHeading && note.name?.trim() && note.name.trim().toLowerCase() !== 'note') {
      return `# ${note.name.trim()}\n${rawText}`;
    }
    return rawText;
  }

  if (note.name?.trim() && note.name.trim().toLowerCase() !== 'note') {
    return `# ${note.name.trim()}`;
  }
  return '';
}

export function createStarterMasterStickyNotes(
  viewportWidth = 1440,
  viewportHeight = 900,
): StickyNoteItem[] {
  if (viewportWidth < 768) {
    const width = Math.min(288, Math.max(220, viewportWidth - 40));
    const centeredX = Math.max(16, Math.round((viewportWidth - width) / 2));
    const clockSize = Math.min(viewportWidth, viewportHeight) * 0.96;
    const clockTop = Math.round((viewportHeight - clockSize) / 2);
    const clockBottom = Math.round((viewportHeight + clockSize) / 2);
    const topNoteHeight = Math.max(108, Math.min(130, clockTop - 78));
    const topNoteY = Math.max(58, clockTop - topNoteHeight - 16);
    const bottomNoteY = Math.min(viewportHeight - 216, clockBottom + 12);

    const note1 = createStickyNote(
      MASTER_SCOPE_KEY,
      centeredX,
      topNoteY,
      MONOCHROME_STICKY_TINTS[0].hex,
      '',
      [],
      'context',
    );
    note1.text = '# Focus\nPin ideas, handoffs, or reminders right on the sky.\nDouble-click anywhere to drop a note.';
    note1.width = width;
    note1.height = topNoteHeight;

    const note2 = createStickyNote(
      MASTER_SCOPE_KEY,
      centeredX,
      Math.max(clockBottom + 8, bottomNoteY),
      MONOCHROME_STICKY_TINTS[1].hex,
      '',
      [note1],
      'context',
    );
    note2.text = '# Quick Rules\n1. Keep top priorities visible\n2. Review unread Agora pings';
    note2.width = width;
    note2.height = 114;

    return [note1, note2];
  }

  const rightX = Math.max(460, Math.round(viewportWidth - 310));
  const note1 = createStickyNote(
    MASTER_SCOPE_KEY,
    rightX,
    Math.max(128, Math.round(viewportHeight * 0.17)),
    MONOCHROME_STICKY_TINTS[0].hex,
    '',
    [],
    'context',
  );
  note1.text = '# Focus\nPin ideas, handoffs, or reminders right on the sky.\nDouble-click anywhere to drop a note.';
  note1.width = 236;
  note1.height = 138;

  const note2 = createStickyNote(
    MASTER_SCOPE_KEY,
    Math.max(28, Math.round(viewportWidth * 0.05)),
    Math.max(134, Math.round(viewportHeight * 0.19)),
    MONOCHROME_STICKY_TINTS[1].hex,
    '',
    [note1],
    'context',
  );
  note2.text = '# Quick Rules\n1. Keep top priorities visible\n2. Review unread Agora pings';
  note2.width = 232;
  note2.height = 136;

  return [note1, note2];
}

export function loadMasterElements(): CanvasElement[] {
  if (typeof window === 'undefined') return [];
  try {
    const raw = window.localStorage.getItem(MASTER_DRAWINGS_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as CanvasElement[]) : [];
  } catch {
    return [];
  }
}

export function saveMasterElements(elements: CanvasElement[]): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(MASTER_DRAWINGS_STORAGE_KEY, JSON.stringify(elements));
  } catch {
    // Ignore storage quota errors
  }
}

export function loadMasterPreferences(): MasterCanvasPreferences {
  if (typeof window === 'undefined') return DEFAULT_MASTER_PREFERENCES;
  try {
    const raw = window.localStorage.getItem(MASTER_PREFS_STORAGE_KEY);
    if (!raw) return DEFAULT_MASTER_PREFERENCES;
    const parsed = JSON.parse(raw) as Partial<MasterCanvasPreferences>;
    return {
      clockFormat: parsed.clockFormat === '12h' ? '12h' : '24h',
      showSeconds: Boolean(parsed.showSeconds),
      showNotifications: parsed.showNotifications !== false,
      showRequestGraph: parsed.showRequestGraph !== false,
      widgetsLocked: Boolean(parsed.widgetsLocked),
      inkColor: typeof parsed.inkColor === 'string' && parsed.inkColor.trim() ? parsed.inkColor : '#F1F5F9',
      widgetPositions: {
        notifications: parsed.widgetPositions?.notifications ?? DEFAULT_MASTER_PREFERENCES.widgetPositions.notifications,
        requestGraph: parsed.widgetPositions?.requestGraph ?? DEFAULT_MASTER_PREFERENCES.widgetPositions.requestGraph,
        date: parsed.widgetPositions?.date ?? DEFAULT_MASTER_PREFERENCES.widgetPositions.date,
        weather: parsed.widgetPositions?.weather ?? DEFAULT_MASTER_PREFERENCES.widgetPositions.weather,
      },
    };
  } catch {
    return DEFAULT_MASTER_PREFERENCES;
  }
}

export function saveMasterPreferences(prefs: MasterCanvasPreferences): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(MASTER_PREFS_STORAGE_KEY, JSON.stringify(prefs));
  } catch {
    // Ignore storage quota errors
  }
}

export function loadMasterViewport(): CanvasViewport {
  if (typeof window === 'undefined') return { x: 0, y: 0, zoom: 1 };
  try {
    const raw = window.localStorage.getItem(MASTER_VIEWPORT_STORAGE_KEY);
    if (!raw) return { x: 0, y: 0, zoom: 1 };
    const parsed = JSON.parse(raw) as Partial<CanvasViewport>;
    return {
      x: Number.isFinite(parsed.x) ? Number(parsed.x) : 0,
      y: Number.isFinite(parsed.y) ? Number(parsed.y) : 0,
      zoom: clampCanvasZoom(Number(parsed.zoom ?? 1)),
    };
  } catch {
    return { x: 0, y: 0, zoom: 1 };
  }
}

export function saveMasterViewport(viewport: CanvasViewport): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(MASTER_VIEWPORT_STORAGE_KEY, JSON.stringify(viewport));
  } catch {
    // Ignore storage quota errors
  }
}

export function loadDismissedNotificationIds(): string[] {
  if (typeof window === 'undefined') return [];
  try {
    const raw = window.localStorage.getItem(MASTER_DISMISSED_NOTIFS_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((id): id is string => typeof id === 'string') : [];
  } catch {
    return [];
  }
}

export function saveDismissedNotificationIds(ids: string[]): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(
      MASTER_DISMISSED_NOTIFS_STORAGE_KEY,
      JSON.stringify(Array.from(new Set(ids)).slice(-200)),
    );
  } catch {
    // Ignore storage quota errors
  }
}
