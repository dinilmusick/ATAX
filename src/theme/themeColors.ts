export type ThemeColorMode = 'light' | 'dark';

export interface RgbColor {
  r: number;
  g: number;
  b: number;
  a?: number;
}

export interface HslColor {
  h: number;
  s: number;
  l: number;
  a?: number;
}

export const MAX_THEME_SATURATION = 34;

function clamp(n: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, n));
}

export function hexToRgb(hex: string): RgbColor | null {
  const clean = hex.trim().replace(/^#/, '');
  if (/^[0-9a-f]{3}$/i.test(clean)) {
    return {
      r: parseInt(clean[0] + clean[0], 16),
      g: parseInt(clean[1] + clean[1], 16),
      b: parseInt(clean[2] + clean[2], 16),
    };
  }
  if (/^[0-9a-f]{6}$/i.test(clean)) {
    return {
      r: parseInt(clean.slice(0, 2), 16),
      g: parseInt(clean.slice(2, 4), 16),
      b: parseInt(clean.slice(4, 6), 16),
    };
  }
  if (/^[0-9a-f]{8}$/i.test(clean)) {
    return {
      r: parseInt(clean.slice(0, 2), 16),
      g: parseInt(clean.slice(2, 4), 16),
      b: parseInt(clean.slice(4, 6), 16),
      a: parseInt(clean.slice(6, 8), 16) / 255,
    };
  }
  return null;
}

export function rgbToHsl(r: number, g: number, b: number, a?: number): HslColor {
  const rn = clamp(r, 0, 255) / 255;
  const gn = clamp(g, 0, 255) / 255;
  const bn = clamp(b, 0, 255) / 255;
  const max = Math.max(rn, gn, bn);
  const min = Math.min(rn, gn, bn);
  const l = (max + min) / 2;
  const d = max - min;
  let h = 0;
  let s = 0;

  if (d > 1e-6) {
    s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
    switch (max) {
      case rn:
        h = (gn - bn) / d + (gn < bn ? 6 : 0);
        break;
      case gn:
        h = (bn - rn) / d + 2;
        break;
      default:
        h = (rn - gn) / d + 4;
        break;
    }
    h *= 60;
  }

  return {
    h: ((Math.round(h * 10) / 10) % 360 + 360) % 360,
    s: Math.round(s * 1000) / 10,
    l: Math.round(l * 1000) / 10,
    ...(a !== undefined ? { a } : {}),
  };
}

export function hslToHex(h: number, s: number, l: number): string {
  const hue = ((h % 360) + 360) % 360;
  const sat = clamp(s, 0, 100) / 100;
  const lig = clamp(l, 0, 100) / 100;
  const a = sat * Math.min(lig, 1 - lig);
  const f = (n: number) => {
    const k = (n + hue / 30) % 12;
    const color = lig - a * Math.max(Math.min(k - 3, 9 - k, 1), -1);
    return Math.round(clamp(color, 0, 1) * 255)
      .toString(16)
      .padStart(2, '0');
  };
  return `#${f(0)}${f(8)}${f(4)}`.toUpperCase();
}

export function hslToRgb(h: number, s: number, l: number): RgbColor {
  const hex = hslToHex(h, s, l);
  return hexToRgb(hex) || { r: 0, g: 0, b: 0 };
}

export function parseColorToHsl(color: string): HslColor | null {
  const trimmed = color.trim();
  const hexRgb = hexToRgb(trimmed);
  if (hexRgb) {
    return rgbToHsl(hexRgb.r, hexRgb.g, hexRgb.b, hexRgb.a);
  }

  const rgbMatch = trimmed.match(
    /^rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)(?:\s*,\s*([\d.]+))?\s*\)$/i
  );
  if (rgbMatch) {
    return rgbToHsl(
      Number(rgbMatch[1]),
      Number(rgbMatch[2]),
      Number(rgbMatch[3]),
      rgbMatch[4] !== undefined ? Number(rgbMatch[4]) : undefined
    );
  }

  const hslMatch = trimmed.match(
    /^hsla?\(\s*([\d.-]+)\s*,\s*([\d.]+)%\s*,\s*([\d.]+)%(?:\s*,\s*([\d.]+))?\s*\)$/i
  );
  if (hslMatch) {
    return {
      h: ((Number(hslMatch[1]) % 360) + 360) % 360,
      s: clamp(Number(hslMatch[2]), 0, 100),
      l: clamp(Number(hslMatch[3]), 0, 100),
      ...(hslMatch[4] !== undefined ? { a: clamp(Number(hslMatch[4]), 0, 1) } : {}),
    };
  }

  return null;
}

export function getRelativeLuminance(color: string): number {
  const hsl = parseColorToHsl(color);
  const rgb = hexToRgb(color) || (hsl ? hslToRgb(hsl.h, hsl.s, hsl.l) : null);
  if (!rgb) return 0.1;
  const toLinear = (c: number) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  };
  return 0.2126 * toLinear(rgb.r) + 0.7152 * toLinear(rgb.g) + 0.0722 * toLinear(rgb.b);
}

export function getContrastRatio(fg: string, bg: string): number {
  const l1 = getRelativeLuminance(fg);
  const l2 = getRelativeLuminance(bg);
  const lighter = Math.max(l1, l2);
  const darker = Math.min(l1, l2);
  return (lighter + 0.05) / (darker + 0.05);
}

export function getHueDistanceDegrees(h1: number, h2: number): number {
  const a = ((h1 % 360) + 360) % 360;
  const b = ((h2 % 360) + 360) % 360;
  const diff = Math.abs(a - b);
  return Math.min(diff, 360 - diff);
}

/**
 * Clamps ANY color string (hex, rgb/rgba, hsl/hsla) so saturation never exceeds maxSat
 * (pastel, desaturated aesthetic across both Light and Dark modes).
 */
export function clampPastelColor(
  color: string,
  maxSat = MAX_THEME_SATURATION,
  options?: { minSat?: number; minLightness?: number; maxLightness?: number }
): string {
  const parsed = parseColorToHsl(color);
  if (!parsed) return color;

  const clampedSat = clamp(
    parsed.s,
    options?.minSat ?? 0,
    maxSat
  );
  const clampedLig = clamp(
    parsed.l,
    options?.minLightness ?? 0,
    options?.maxLightness ?? 100
  );

  const trimmed = color.trim().toLowerCase();
  if (parsed.a !== undefined && (trimmed.startsWith('rgba(') || trimmed.startsWith('hsla('))) {
    const rgb = hslToRgb(parsed.h, clampedSat, clampedLig);
    return `rgba(${rgb.r}, ${rgb.g}, ${rgb.b}, ${Number(parsed.a.toFixed(3))})`;
  }

  return hslToHex(parsed.h, clampedSat, clampedLig);
}

/**
 * Computes a foreground ink color placed on the opposite side of the color wheel (~180deg away)
 * from the background hue, clamped to pastel/desaturated saturation, and lightness-tuned
 * to meet or exceed the requested WCAG contrast ratio against the background.
 */
export function deriveOppositeWheelTextColor(
  backgroundHex: string,
  options?: {
    fallbackHue?: number;
    saturation?: number;
    minContrast?: number;
    muted?: boolean;
  }
): string {
  const bgHsl = parseColorToHsl(backgroundHex) || { h: options?.fallbackHue ?? 30, s: 18, l: 12 };
  const effectiveBgHue = bgHsl.s >= 4 ? bgHsl.h : (options?.fallbackHue ?? bgHsl.h);
  const oppositeHue = (effectiveBgHue + 180) % 360;
  const bgLum = getRelativeLuminance(backgroundHex);
  const bgIsLight = bgLum > 0.36;

  const sat = clamp(
    options?.saturation ?? (options?.muted ? 18 : 24),
    12,
    MAX_THEME_SATURATION
  );
  const targetMinContrast = options?.minContrast ?? (options?.muted ? 4.5 : 7.0);

  let lightness = bgIsLight
    ? (options?.muted ? 34 : 18)
    : (options?.muted ? 72 : 90);

  let candidate = hslToHex(oppositeHue, sat, lightness);
  for (let step = 0; step < 18; step += 1) {
    if (getContrastRatio(candidate, backgroundHex) >= targetMinContrast) {
      break;
    }
    lightness = bgIsLight ? Math.max(8, lightness - 2) : Math.min(96, lightness + 2);
    candidate = hslToHex(oppositeHue, sat, lightness);
  }
  return candidate;
}

export interface DesaturatedOppositePalette {
  isLight: boolean;
  titleColor: string;
  bodyColor: string;
  mutedColor: string;
  dividerColor: string;
  trackBg: string;
}

export function getDesaturatedOppositePalette(bodyColor: string): DesaturatedOppositePalette {
  const safeBody = clampPastelColor(bodyColor, MAX_THEME_SATURATION);
  const isLight = getRelativeLuminance(safeBody) > 0.36;
  const titleColor = deriveOppositeWheelTextColor(safeBody, {
    saturation: 24,
    minContrast: 7.0,
  });
  const bodyInk = deriveOppositeWheelTextColor(safeBody, {
    saturation: 20,
    minContrast: 5.5,
  });
  const mutedColor = deriveOppositeWheelTextColor(safeBody, {
    saturation: 16,
    minContrast: 4.5,
    muted: true,
  });
  const inkRgb = hexToRgb(titleColor) || (isLight ? { r: 24, g: 30, b: 38 } : { r: 224, g: 232, b: 240 });

  return {
    isLight,
    titleColor,
    bodyColor: bodyInk,
    mutedColor,
    dividerColor: `rgba(${inkRgb.r}, ${inkRgb.g}, ${inkRgb.b}, 0.2)`,
    trackBg: isLight
      ? `rgba(${inkRgb.r}, ${inkRgb.g}, ${inkRgb.b}, 0.12)`
      : `rgba(12, 14, 18, 0.34)`,
  };
}

export interface ThemeColorTokenBag {
  canvas: string;
  canvasPanel: string;
  canvasPanelStrong: string;
  grid: string;
  text: string;
  textMuted: string;
  nodeText: string;
  nodeMuted: string;
  nodeBorder: string;
  nodeBorderSelected: string;
  edge: string;
  edgeSelected: string;
  handle: string;
  handleBorder: string;
  accent: string;
  accentSoft: string;
  nodeSystem: string;
  nodeSubsystem: string;
  nodeBranching: string;
  nodeObject: string;
  nodeEval: string;
  nodeCapability: string;
  nodeScript: string;
  nodeAnnotation: string;
  shadow: string;
  radius: string;
  fontDisplay: string;
  fontBody: string;
  fontMono: string;
}

/**
 * Enforces both non-negotiable theme rules across Light & Dark modes with NO exception:
 * 1) Every theme color (surfaces, accents, borders, edges, handles, nodes, ink) is pastel/desaturated (S <= 34%).
 * 2) Text & muted ink colors sit near the opposite side of the color wheel (~180deg) from their paired background
 *    and maintain high contrast in both Light and Dark modes.
 */
export function enforceThemeTokensRules<T extends ThemeColorTokenBag>(
  raw: T,
  mode: ThemeColorMode
): T {
  const isLight = mode === 'light';
  const clampSurface = (c: string) =>
    clampPastelColor(c, MAX_THEME_SATURATION, {
      minSat: 10,
      minLightness: isLight ? 78 : 6,
      maxLightness: isLight ? 95 : 28,
    });
  const clampAccent = (c: string) =>
    clampPastelColor(c, MAX_THEME_SATURATION, {
      minSat: 16,
      minLightness: isLight ? 36 : 56,
      maxLightness: isLight ? 58 : 74,
    });

  const canvas = clampPastelColor(raw.canvas, MAX_THEME_SATURATION, {
    minSat: 12,
    minLightness: isLight ? 89 : 6,
    maxLightness: isLight ? 95 : 13,
  });
  const canvasPanel = clampPastelColor(raw.canvasPanel, MAX_THEME_SATURATION, {
    minSat: 12,
    minLightness: isLight ? 91 : 9,
    maxLightness: isLight ? 96 : 16,
  });
  const canvasPanelStrong = clampPastelColor(raw.canvasPanelStrong, MAX_THEME_SATURATION, {
    minSat: 12,
    minLightness: isLight ? 85 : 13,
    maxLightness: isLight ? 92 : 21,
  });

  const nodeSystem = clampSurface(raw.nodeSystem);
  const nodeSubsystem = clampSurface(raw.nodeSubsystem);
  const nodeBranching = clampSurface(raw.nodeBranching);
  const nodeObject = clampSurface(raw.nodeObject);
  const nodeEval = clampSurface(raw.nodeEval);
  const nodeCapability = clampSurface(raw.nodeCapability);
  const nodeScript = clampSurface(raw.nodeScript);
  const nodeAnnotation = clampSurface(raw.nodeAnnotation);

  const canvasHue = parseColorToHsl(canvas)?.h ?? 30;
  const nodeHue = parseColorToHsl(nodeSystem)?.h ?? canvasHue;

  const text = deriveOppositeWheelTextColor(canvas, {
    fallbackHue: canvasHue,
    saturation: 24,
    minContrast: 7.5,
  });
  const textMuted = deriveOppositeWheelTextColor(canvas, {
    fallbackHue: canvasHue,
    saturation: 18,
    minContrast: 4.6,
    muted: true,
  });

  // Ensure nodeText has >= 4.5 contrast across both primary node fill AND canvasPanelStrong (used for tiles)
  let nodeText = deriveOppositeWheelTextColor(nodeSystem, {
    fallbackHue: nodeHue,
    saturation: 24,
    minContrast: 7.0,
  });
  if (getContrastRatio(nodeText, canvasPanelStrong) < 5.5) {
    nodeText = deriveOppositeWheelTextColor(canvasPanelStrong, {
      fallbackHue: nodeHue,
      saturation: 24,
      minContrast: 7.0,
    });
  }
  const nodeMuted = deriveOppositeWheelTextColor(nodeSystem, {
    fallbackHue: nodeHue,
    saturation: 18,
    minContrast: 4.5,
    muted: true,
  });

  const accent = clampAccent(raw.accent);
  const accentRgb = hexToRgb(accent) || { r: 164, g: 138, b: 112 };

  return {
    ...raw,
    canvas,
    canvasPanel,
    canvasPanelStrong,
    grid: clampPastelColor(raw.grid, MAX_THEME_SATURATION),
    text,
    textMuted,
    nodeText,
    nodeMuted,
    nodeBorder: clampPastelColor(raw.nodeBorder, MAX_THEME_SATURATION, {
      minSat: 12,
      minLightness: isLight ? 56 : 32,
      maxLightness: isLight ? 72 : 48,
    }),
    nodeBorderSelected: clampAccent(raw.nodeBorderSelected),
    edge: clampAccent(raw.edge),
    edgeSelected: clampPastelColor(raw.edgeSelected, MAX_THEME_SATURATION, {
      minSat: 18,
      minLightness: isLight ? 34 : 62,
      maxLightness: isLight ? 54 : 78,
    }),
    handle: clampAccent(raw.handle),
    handleBorder: isLight ? canvas : canvasPanelStrong,
    accent,
    accentSoft: `rgba(${accentRgb.r}, ${accentRgb.g}, ${accentRgb.b}, ${isLight ? '0.16' : '0.20'})`,
    nodeSystem,
    nodeSubsystem,
    nodeBranching,
    nodeObject,
    nodeEval,
    nodeCapability,
    nodeScript,
    nodeAnnotation,
  };
}
