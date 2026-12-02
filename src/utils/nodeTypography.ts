import type { CSSProperties } from 'react';
import type { CapabilityRecord } from '../types/substrate';

export type CapabilityVisualKind =
  | 'mcp'
  | 'api'
  | 'scripts'
  | 'repo'
  | 'skills'
  | 'workflow'
  | 'general';

export interface NodeTitleLayout {
  fontSizePx: number;
  lineHeight: number;
  fontWeight: number;
}

export function computeNodeTitleLayout(params: {
  title: string;
  widthPx: number;
  heightPx: number;
  compact?: boolean;
}): NodeTitleLayout {
  const { title, widthPx, heightPx, compact = false } = params;
  const trimmed = (title || '').trim();
  const charCount = trimmed.length;
  const words = trimmed ? trimmed.split(/\s+/) : [];
  const longestWord = words.reduce((max, w) => Math.max(max, w.length), 0);

  const areaScale = Math.min(1.08, Math.max(0.78, Math.sqrt((widthPx * heightPx) / (296 * 124))));
  let baseFont = compact ? 12.5 : 14;

  if (charCount > 68) {
    baseFont = compact ? 9.5 : 10;
  } else if (charCount > 46) {
    baseFont = compact ? 10 : 10.75;
  } else if (charCount > 30) {
    baseFont = compact ? 10.75 : 11.5;
  } else if (charCount > 18) {
    baseFont = compact ? 11.5 : 12.5;
  }

  if (longestWord >= 20) {
    baseFont = Math.min(baseFont, 9.75);
  } else if (longestWord >= 14) {
    baseFont = Math.min(baseFont, 10.75);
  }

  if (heightPx <= 96) {
    baseFont = Math.min(baseFont, 11.5);
  }

  const fontSizePx = Math.round(Math.max(9.25, Math.min(15, baseFont * areaScale)) * 4) / 4;
  const lineHeight = fontSizePx <= 10.5 ? 1.15 : 1.22;
  const fontWeight = fontSizePx >= 12 ? 700 : 600;

  return {
    fontSizePx,
    lineHeight,
    fontWeight,
  };
}

export function getNodeTitleWrapStyle(
  titleColor: string,
  layout: NodeTitleLayout
): CSSProperties {
  return {
    color: titleColor,
    fontSize: `${layout.fontSizePx}px`,
    lineHeight: layout.lineHeight,
    fontWeight: layout.fontWeight,
    overflowWrap: 'anywhere',
    wordBreak: 'break-word',
    textWrap: 'balance',
  };
}

export function inferCapabilityVisualKind(
  cap?: Partial<CapabilityRecord> & { kind?: 'capability' | 'workflow'; slug?: string; name?: string }
): CapabilityVisualKind {
  if (!cap) return 'general';
  if (cap.kind === 'workflow') return 'workflow';

  const mcpCount = (cap.mcpServers?.length ?? 0) + (cap.mcpExports?.length ?? 0);
  const apiCount = cap.endpoints?.length ?? 0;
  const scriptCount = cap.scripts?.length ?? 0;
  const repoCount = cap.repos?.length ?? 0;
  const skillCount = cap.skills?.length ?? 0;

  const entries: Array<{ kind: CapabilityVisualKind; count: number }> = [
    { kind: 'mcp', count: mcpCount },
    { kind: 'api', count: apiCount },
    { kind: 'scripts', count: scriptCount },
    { kind: 'repo', count: repoCount },
    { kind: 'skills', count: skillCount },
  ];
  const ranked = entries.sort((a, b) => b.count - a.count);

  if (ranked[0].count > 0) {
    return ranked[0].kind;
  }

  const hint = `${cap.slug || ''} ${cap.name || ''}`.toLowerCase();
  if (hint.includes('mcp')) return 'mcp';
  if (hint.includes('api') || hint.includes('http') || hint.includes('webhook')) return 'api';
  if (hint.includes('script') || hint.includes('cli') || hint.includes('shell')) return 'scripts';
  if (hint.includes('repo') || hint.includes('git') || hint.includes('github')) return 'repo';
  if (hint.includes('skill') || hint.includes('agent')) return 'skills';
  if (hint.includes('workflow') || hint.includes('pipeline')) return 'workflow';

  return 'general';
}
