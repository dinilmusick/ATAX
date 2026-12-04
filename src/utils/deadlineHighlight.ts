import type { DeadlineUrgencyLevel } from '../types/substrate';
import {
  clampPastelColor,
  getDesaturatedOppositePalette,
  getRelativeLuminance as themeGetRelativeLuminance,
  hslToHex,
  MAX_THEME_SATURATION,
} from '../theme/themeColors';

export interface DeadlineHighlightInput {
  startAt?: string | null;
  deadlineAt?: string | null;
  status?: string | null;
  nowMs?: number;
  defaultStroke: string;
}

export interface DeadlineHighlightResult {
  level: DeadlineUrgencyLevel;
  strokeColor: string;
  selectedStrokeColor: string;
  glowRgba: string;
  badgeBg: string;
  badgeText: string;
  badgeBorder: string;
  remainingPercent: number | null;
  remainingLabel: string;
  statusText: string;
}

const DEFAULT_FALLBACK_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;

export function formatDurationCompact(ms: number): string {
  const abs = Math.abs(ms);
  const mins = Math.round(abs / 60_000);
  if (mins < 60) return `${Math.max(1, mins)}m`;
  const hours = Math.round(abs / 3_600_000);
  if (hours < 48) return `${hours}h`;
  const days = Math.round(abs / 86_400_000);
  return `${days}d`;
}

export function computeDeadlineHighlight(input: DeadlineHighlightInput): DeadlineHighlightResult {
  const {
    startAt,
    deadlineAt,
    status,
    nowMs = Date.now(),
    defaultStroke,
  } = input;

  const safeDefaultStroke = clampPastelColor(defaultStroke, MAX_THEME_SATURATION);

  if (!deadlineAt) {
    return {
      level: 'none',
      strokeColor: safeDefaultStroke,
      selectedStrokeColor: 'var(--atax-theme-node-border-selected)',
      glowRgba: 'rgba(148, 163, 184, 0.14)',
      badgeBg: 'var(--atax-theme-canvas-panel-strong)',
      badgeText: 'var(--atax-theme-node-muted)',
      badgeBorder: 'var(--atax-theme-node-border)',
      remainingPercent: null,
      remainingLabel: 'No deadline',
      statusText: 'No deadline set',
    };
  }

  const deadlineMs = Date.parse(deadlineAt);
  if (Number.isNaN(deadlineMs)) {
    return {
      level: 'none',
      strokeColor: safeDefaultStroke,
      selectedStrokeColor: 'var(--atax-theme-node-border-selected)',
      glowRgba: 'rgba(148, 163, 184, 0.14)',
      badgeBg: 'var(--atax-theme-canvas-panel-strong)',
      badgeText: 'var(--atax-theme-node-muted)',
      badgeBorder: 'var(--atax-theme-node-border)',
      remainingPercent: null,
      remainingLabel: 'No deadline',
      statusText: 'No deadline set',
    };
  }

  const parsedStart = startAt ? Date.parse(startAt) : Number.NaN;
  const startMs =
    !Number.isNaN(parsedStart) && parsedStart < deadlineMs
      ? parsedStart
      : deadlineMs - DEFAULT_FALLBACK_WINDOW_MS;

  const totalMs = Math.max(1, deadlineMs - startMs);
  const remainingMs = deadlineMs - nowMs;
  const ratio = remainingMs / totalMs;
  const remainingPercent = Math.max(0, Math.min(100, Math.round(ratio * 100)));

  const normalizedStatus = (status || '').toLowerCase();
  if (normalizedStatus === 'completed' || normalizedStatus === 'verified') {
    return {
      level: 'green',
      strokeColor: hslToHex(142, 32, 58),
      selectedStrokeColor: hslToHex(142, 32, 74),
      glowRgba: 'rgba(116, 186, 142, 0.28)',
      badgeBg: hslToHex(142, 26, 24),
      badgeText: hslToHex(322, 24, 90),
      badgeBorder: hslToHex(142, 32, 54),
      remainingPercent: 100,
      remainingLabel: 'Done',
      statusText: 'Completed before deadline',
    };
  }

  // Red: <= 5% remaining OR overdue
  if (remainingMs <= 0 || ratio <= 0.05) {
    const label = remainingMs <= 0 ? `Overdue ${formatDurationCompact(remainingMs)}` : `${formatDurationCompact(remainingMs)} left`;
    return {
      level: 'red',
      strokeColor: hslToHex(0, 34, 62),
      selectedStrokeColor: hslToHex(0, 34, 76),
      glowRgba: 'rgba(191, 125, 125, 0.34)',
      badgeBg: hslToHex(0, 26, 26),
      badgeText: hslToHex(180, 22, 90),
      badgeBorder: hslToHex(0, 34, 58),
      remainingPercent,
      remainingLabel: label,
      statusText: remainingMs <= 0 ? 'Overdue' : `Critical (<=5% · ${remainingPercent}% left)`,
    };
  }

  // Orange: > 5% and <= 25% remaining
  if (ratio <= 0.25) {
    return {
      level: 'orange',
      strokeColor: hslToHex(26, 34, 60),
      selectedStrokeColor: hslToHex(26, 34, 74),
      glowRgba: 'rgba(189, 149, 118, 0.30)',
      badgeBg: hslToHex(26, 26, 25),
      badgeText: hslToHex(206, 22, 90),
      badgeBorder: hslToHex(26, 34, 56),
      remainingPercent,
      remainingLabel: `${formatDurationCompact(remainingMs)} left`,
      statusText: `Urgent (${remainingPercent}% time left)`,
    };
  }

  // Yellow: > 25% and <= 50% remaining
  if (ratio <= 0.5) {
    return {
      level: 'yellow',
      strokeColor: hslToHex(46, 34, 60),
      selectedStrokeColor: hslToHex(46, 34, 75),
      glowRgba: 'rgba(187, 174, 118, 0.28)',
      badgeBg: hslToHex(46, 24, 24),
      badgeText: hslToHex(226, 22, 90),
      badgeBorder: hslToHex(46, 32, 56),
      remainingPercent,
      remainingLabel: `${formatDurationCompact(remainingMs)} left`,
      statusText: `Approaching (${remainingPercent}% time left)`,
    };
  }

  // Green: > 50% remaining
  return {
    level: 'green',
    strokeColor: hslToHex(142, 32, 58),
    selectedStrokeColor: hslToHex(142, 32, 74),
    glowRgba: 'rgba(116, 186, 142, 0.26)',
    badgeBg: hslToHex(142, 24, 24),
    badgeText: hslToHex(322, 22, 90),
    badgeBorder: hslToHex(142, 32, 54),
    remainingPercent,
    remainingLabel: `${formatDurationCompact(remainingMs)} left`,
    statusText: `On track (${remainingPercent}% time left)`,
  };
}

export interface NodeTextPalette {
  isLight: boolean;
  titleColor: string;
  bodyColor: string;
  mutedColor: string;
  dividerColor: string;
  trackBg: string;
}

export function getRelativeLuminance(hex: string): number {
  return themeGetRelativeLuminance(hex);
}

export function getContrastTextPalette(bodyColor: string): NodeTextPalette {
  return getDesaturatedOppositePalette(bodyColor);
}
