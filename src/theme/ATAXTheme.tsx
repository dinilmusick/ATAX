import React, { createContext, useContext, useEffect, useMemo, useState } from 'react';
import { DEFAULT_NODE_SPRITE_ICONS, type SpriteIconPackId, type SpriteRoleKey } from '../utils/spriteIcons';
import {
  clampPastelColor,
  enforceThemeTokensRules,
  hexToRgb,
  hslToHex,
  MAX_THEME_SATURATION,
} from './themeColors';
import {
  CANONICAL_FONT_PACKS,
  CURATED_THEME_PACKS,
} from './themePackCatalog';

export type ATAXThemeId = string;
export type ATAXThemeMode = 'light' | 'dark';

export interface ATAXFontPack {
  id: string;
  label: string;
  display: string;
  body: string;
  mono: string;
  googleFontsUrl: string;
}

export interface ATAXThemeTokens {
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

export interface ATAXSpaceBackdropSpec {
  style: 'starfield';
  skyTop: string;
  skyBottom: string;
  nebulaAccent: string;
  starColor: string;
  starCount: number;
}

export interface ATAXThemeDefinition {
  mode: ATAXThemeMode;
  fontPack: ATAXFontPack;
  assetUrls?: Record<string, string>;
  modeAssets?: Record<ATAXThemeMode, Record<string, string>>;
  spaceBackdrop?: ATAXSpaceBackdropSpec;
  isDerived?: boolean;
  id: ATAXThemeId;
  label: string;
  description: string;
  spriteIcons: Partial<Record<SpriteRoleKey, SpriteIconPackId>>;
  tokens: ATAXThemeTokens;
  tokensByMode?: Record<ATAXThemeMode, ATAXThemeTokens>;
}

export const ATAX_FONT_PACKS: Record<string, ATAXFontPack> = {
  aurelkeep: {
    id: 'aurelkeep',
    label: 'Fortress Serif & Sans',
    display: "'Cinzel', Georgia, serif",
    body: "'Plus Jakarta Sans', 'Segoe UI', system-ui, sans-serif",
    mono: "'JetBrains Mono', ui-monospace, monospace",
    googleFontsUrl:
      'https://fonts.googleapis.com/css2?family=Cinzel:wght@600;700&family=Plus+Jakarta+Sans:wght@400;500;600;700&family=JetBrains+Mono:wght@400;500;600;700&display=swap',
  },
  hexcraft: {
    id: 'hexcraft',
    label: 'Elemental Geometric & Plex',
    display: "'Space Grotesk', system-ui, sans-serif",
    body: "'IBM Plex Sans', 'Segoe UI', system-ui, sans-serif",
    mono: "'IBM Plex Mono', ui-monospace, monospace",
    googleFontsUrl:
      'https://fonts.googleapis.com/css2?family=Space+Grotesk:wght@600;700&family=IBM+Plex+Sans:wght@400;500;600;700&family=IBM+Plex+Mono:wght@400;500;600;700&display=swap',
  },
  obsidian: {
    id: 'obsidian',
    label: 'Arcane Editorial',
    display: "'Cormorant Garamond', Georgia, serif",
    body: "'Inter', system-ui, sans-serif",
    mono: "'Fira Code', ui-monospace, monospace",
    googleFontsUrl:
      'https://fonts.googleapis.com/css2?family=Cormorant+Garamond:wght@600;700&family=Inter:wght@400;500;600;700&family=Fira+Code:wght@400;500;600;700&display=swap',
  },
  cyber: {
    id: 'cyber',
    label: 'Cybernetic Tech',
    display: "'Chakra Petch', system-ui, sans-serif",
    body: "'Manrope', system-ui, sans-serif",
    mono: "'Share Tech Mono', ui-monospace, monospace",
    googleFontsUrl:
      'https://fonts.googleapis.com/css2?family=Chakra+Petch:wght@600;700&family=Manrope:wght@400;500;600;700&family=Share+Tech+Mono&display=swap',
  },
  foundry: {
    id: 'foundry',
    label: 'Foundry Brutalist',
    display: "'Syne', system-ui, sans-serif",
    body: "'DM Sans', system-ui, sans-serif",
    mono: "'Space Mono', ui-monospace, monospace",
    googleFontsUrl:
      'https://fonts.googleapis.com/css2?family=Syne:wght@600;700&family=DM+Sans:wght@400;500;700&family=Space+Mono:wght@400;700&display=swap',
  },
  citadel: {
    id: 'citadel',
    label: 'Citadel Kinetic',
    display: "'Oxanium', system-ui, sans-serif",
    body: "'Source Sans 3', system-ui, sans-serif",
    mono: "'JetBrains Mono', ui-monospace, monospace",
    googleFontsUrl:
      'https://fonts.googleapis.com/css2?family=Oxanium:wght@600;700&family=Source+Sans+3:wght@400;600;700&family=JetBrains+Mono:wght@400;500;600;700&display=swap',
  },
  'verdant-grove': CANONICAL_FONT_PACKS['verdant-grove'],
  'nordic-fjord': CANONICAL_FONT_PACKS['nordic-fjord'],
};

const DERIVED_FONT_PACK_KEYS = ['obsidian', 'cyber', 'foundry', 'citadel'] as const;

function hashThemeId(id: string): number {
  let h = 2166136261;
  for (let i = 0; i < id.length; i += 1) {
    h ^= id.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

function selectFontPackForTheme(id: string): ATAXFontPack {
  if (ATAX_FONT_PACKS[id]) return ATAX_FONT_PACKS[id];
  const key = DERIVED_FONT_PACK_KEYS[hashThemeId(id) % DERIVED_FONT_PACK_KEYS.length];
  return ATAX_FONT_PACKS[key];
}

function svgDataUri(svg: string): string {
  return `data:image/svg+xml;utf8,${encodeURIComponent(svg.replace(/\s+/g, ' ').trim())}`;
}

function buildBundledBodyAssets(
  themeId: string,
  tokens: ATAXThemeTokens,
  mode: ATAXThemeMode
): Record<string, string> {
  const isHex = themeId === 'hexcraft';
  const themeHash = hashThemeId(themeId);
  const stroke = tokens.nodeBorder;
  const accent = tokens.accent;
  const panel = tokens.canvasPanel;
  const panelStrong = tokens.canvasPanelStrong;
  const innerAlpha = mode === 'light' ? '0.28' : '0.32';
  const cornerAlpha = mode === 'light' ? '0.75' : '0.85';
  const detailAlpha = mode === 'light' ? '0.20' : '0.24';
  const bgStrokeAlpha = mode === 'light' ? '0.12' : '0.11';
  const bgSubtleAlpha = mode === 'light' ? '0.07' : '0.06';

  const makeCorners = (accentColor: string) =>
    isHex
      ? `<path d="M2 20V12L12 2h10M258 2h10l10 10v8M2 120v8l10 10h10M258 138h10l10-10v-8" fill="none" stroke="${accentColor}" stroke-opacity="${cornerAlpha}" stroke-width="2"/>`
      : `<path d="M2 16L16 2M264 2L278 16M2 124L16 138M264 138L278 124" stroke="${accentColor}" stroke-opacity="${cornerAlpha}" stroke-width="1.6"/>`;

  const makeRivets = (accentColor: string, cx1 = 13, cx2 = 267, cy1 = 13, cy2 = 127) =>
    isHex
      ? `<rect x="${cx1 - 2}" y="${cy1 - 2}" width="4" height="4" fill="${accentColor}" fill-opacity="0.72"/><rect x="${cx2 - 2}" y="${cy1 - 2}" width="4" height="4" fill="${accentColor}" fill-opacity="0.72"/><rect x="${cx1 - 2}" y="${cy2 - 2}" width="4" height="4" fill="${accentColor}" fill-opacity="0.72"/><rect x="${cx2 - 2}" y="${cy2 - 2}" width="4" height="4" fill="${accentColor}" fill-opacity="0.72"/>`
      : `<circle cx="${cx1}" cy="${cy1}" r="2" fill="${accentColor}" fill-opacity="0.72"/><circle cx="${cx2}" cy="${cy1}" r="2" fill="${accentColor}" fill-opacity="0.72"/><circle cx="${cx1}" cy="${cy2}" r="2" fill="${accentColor}" fill-opacity="0.72"/><circle cx="${cx2}" cy="${cy2}" r="2" fill="${accentColor}" fill-opacity="0.72"/>`;

  const wrapNodeSvg = (inner: string, roleTag: string, viewBox = '0 0 280 140') =>
    svgDataUri(
      `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${viewBox}" preserveAspectRatio="none" data-role="${roleTag}" data-theme="${themeId}" data-seed="${themeHash % 997}">${inner}</svg>`
    );

  // 1. Vision — Elevated architectural horizon crest & twin pilasters
  const visionBody = wrapNodeSvg(
    isHex
      ? `<path d="M18 18 L140 3 L262 18 L276 34 L276 126 L262 137 L18 137 L4 126 L4 34 Z" fill="${tokens.nodeSystem}" stroke="${stroke}" stroke-width="2"/>
         <path d="M24 24 L140 10 L256 24 L269 38 L269 121 L256 131 L24 131 L11 121 L11 38 Z" fill="none" stroke="${accent}" stroke-opacity="${innerAlpha}" stroke-width="1"/>
         <polygon points="140,4 146,10 140,16 134,10" fill="${accent}" fill-opacity="0.82"/>
         <line x1="20" y1="34" x2="20" y2="122" stroke="${accent}" stroke-opacity="${detailAlpha}" stroke-width="1.5"/>
         <line x1="260" y1="34" x2="260" y2="122" stroke="${accent}" stroke-opacity="${detailAlpha}" stroke-width="1.5"/>`
      : `<path d="M6 34 Q140 2 274 34 L276 128 Q276 137 266 137 L14 137 Q4 137 4 128 Z" fill="${tokens.nodeSystem}" stroke="${stroke}" stroke-width="2"/>
         <path d="M12 38 Q140 9 268 38 L270 124 Q270 131 262 131 L18 131 Q10 131 10 124 Z" fill="none" stroke="${accent}" stroke-opacity="${innerAlpha}" stroke-width="1"/>
         <circle cx="140" cy="14" r="3" fill="${accent}" fill-opacity="0.8"/>
         <line x1="22" y1="44" x2="22" y2="122" stroke="${accent}" stroke-opacity="${detailAlpha}" stroke-width="1.4"/>
         <line x1="258" y1="44" x2="258" y2="122" stroke="${accent}" stroke-opacity="${detailAlpha}" stroke-width="1.4"/>`,
    'vision'
  );

  // 2. Goal — Tactical bastion hexagon with lateral reticle brackets
  const goalBody = wrapNodeSvg(
    `<polygon points="28,4 252,4 277,70 252,136 28,136 3,70" fill="${tokens.nodeSubsystem}" stroke="${stroke}" stroke-width="2"/>
     <polygon points="33,10 247,10 270,70 247,130 33,130 10,70" fill="none" stroke="${accent}" stroke-opacity="${innerAlpha}" stroke-width="1"/>
     <path d="M18 52 L8 70 L18 88 M262 52 L272 70 L262 88" fill="none" stroke="${accent}" stroke-opacity="${cornerAlpha}" stroke-width="2"/>
     ${makeRivets(accent, 36, 244, 18, 122)}`,
    'goal'
  );

  // 3. Agent Task — Stepped armored chassis with corner circuit notches
  const agentTaskBody = wrapNodeSvg(
    `<polygon points="18,3 277,3 277,118 260,137 3,137 3,20" fill="${tokens.nodeCapability}" stroke="${stroke}" stroke-width="2"/>
     <polygon points="22,9 271,9 271,115 256,131 9,131 9,24" fill="none" stroke="${accent}" stroke-opacity="${innerAlpha}" stroke-width="1"/>
     <path d="M3 26 L24 3 M254 137 L277 112" stroke="${accent}" stroke-opacity="${cornerAlpha}" stroke-width="2"/>
     <line x1="26" y1="15" x2="86" y2="15" stroke="${accent}" stroke-opacity="0.55" stroke-width="1.8"/>
     <line x1="194" y1="125" x2="250" y2="125" stroke="${accent}" stroke-opacity="0.55" stroke-width="1.8"/>`,
    'agent_task'
  );

  // 4. Human Task — Drafted workbench tablet with top brass clasps
  const humanTaskBody = wrapNodeSvg(
    `<rect x="4" y="6" width="272" height="128" rx="${isHex ? 4 : 10}" fill="${tokens.nodeAnnotation}" stroke="${stroke}" stroke-width="2"/>
     <rect x="10" y="12" width="260" height="116" rx="${isHex ? 2 : 7}" fill="none" stroke="${accent}" stroke-opacity="${innerAlpha}" stroke-width="1"/>
     <rect x="48" y="2" width="38" height="7" rx="2" fill="${accent}" fill-opacity="0.68"/>
     <rect x="194" y="2" width="38" height="7" rx="2" fill="${accent}" fill-opacity="0.68"/>
     <line x1="22" y1="118" x2="258" y2="118" stroke="${accent}" stroke-opacity="${detailAlpha}" stroke-width="1" stroke-dasharray="6 4"/>`,
    'human_task'
  );

  // 5. System — Heavy octagonal fortress bastion with twin structural datum lines
  const systemBody = wrapNodeSvg(
    `<polygon points="22,3 258,3 277,22 277,118 258,137 22,137 3,118 3,22" fill="${tokens.nodeSystem}" stroke="${stroke}" stroke-width="2.2"/>
     <polygon points="26,9 254,9 271,26 271,114 254,131 26,131 9,114 9,26" fill="none" stroke="${accent}" stroke-opacity="${innerAlpha}" stroke-width="1"/>
     ${makeCorners(accent)}
     <line x1="36" y1="15" x2="244" y2="15" stroke="${accent}" stroke-opacity="0.35" stroke-width="1.5"/>
     <line x1="36" y1="125" x2="244" y2="125" stroke="${accent}" stroke-opacity="0.35" stroke-width="1.5"/>`,
    'system'
  );

  // 6. Subsystem — Asymmetric D-blade / starboard wing plate
  const subsystemBody = wrapNodeSvg(
    `<path d="M5 6 L228 6 L275 40 L275 100 L228 134 L5 134 Z" fill="${tokens.nodeSubsystem}" stroke="${stroke}" stroke-width="2"/>
     <path d="M11 12 L224 12 L268 44 L268 96 L224 128 L11 128 Z" fill="none" stroke="${accent}" stroke-opacity="${innerAlpha}" stroke-width="1"/>
     <line x1="16" y1="16" x2="16" y2="124" stroke="${accent}" stroke-opacity="${cornerAlpha}" stroke-width="2.5"/>
     <path d="M236 16 L266 44 M236 124 L266 96" stroke="${accent}" stroke-opacity="0.55" stroke-width="1.6"/>`,
    'subsystem'
  );

  // 7. Capability — Runic lozenge vessel with center diamond ring
  const capabilityBody = wrapNodeSvg(
    `<polygon points="14,3 266,3 277,16 277,124 266,137 14,137 3,124 3,16" fill="${tokens.nodeCapability}" stroke="${stroke}" stroke-width="2"/>
     <polygon points="22,9 258,9 270,22 270,118 258,131 22,131 10,118 10,22" fill="none" stroke="${accent}" stroke-opacity="${innerAlpha}" stroke-width="1"/>
     <polygon points="140,14 256,70 140,126 24,70" fill="none" stroke="${accent}" stroke-opacity="${detailAlpha}" stroke-width="1"/>
     ${makeRivets(accent, 18, 262, 18, 122)}`,
    'capability'
  );

  // 8. Capability Aspect — Stadium-end aspect capsule with dual side brackets
  const capabilityAspectBody = wrapNodeSvg(
    `<rect x="4" y="8" width="272" height="124" rx="44" fill="${tokens.nodeCapability}" stroke="${stroke}" stroke-width="2"/>
     <rect x="11" y="14" width="258" height="112" rx="38" fill="none" stroke="${accent}" stroke-opacity="${innerAlpha}" stroke-width="1.2"/>
     <path d="M46 14 V126 M234 14 V126" stroke="${accent}" stroke-opacity="0.34" stroke-width="1.2"/>
     <circle cx="26" cy="70" r="3" fill="${accent}" fill-opacity="0.6"/>
     <circle cx="254" cy="70" r="3" fill="${accent}" fill-opacity="0.6"/>`,
    'capability_aspect'
  );

  // 9. Sub-Workflow — Twin-portal nested composition frame
  const subWorkflowBody = wrapNodeSvg(
    `<rect x="3" y="3" width="274" height="134" rx="${isHex ? 2 : 6}" fill="${tokens.nodeCapability}" stroke="${stroke}" stroke-width="2"/>
     <rect x="11" y="11" width="258" height="118" rx="${isHex ? 1 : 4}" fill="none" stroke="${accent}" stroke-opacity="0.52" stroke-width="1.5"/>
     <rect x="18" y="18" width="244" height="104" rx="2" fill="none" stroke="${accent}" stroke-opacity="${detailAlpha}" stroke-width="1" stroke-dasharray="4 3"/>
     <path d="M2 22V2h20M258 2h20v20M2 118v20h20M258 138h20v-20" fill="none" stroke="${accent}" stroke-opacity="${cornerAlpha}" stroke-width="2"/>`,
    'sub_workflow'
  );

  // 10. Multi-In / Single-Out — Converging trapezoid funnel body
  const misoBody = wrapNodeSvg(
    `<polygon points="4,4 206,18 276,48 276,92 206,122 4,136" fill="${tokens.nodeBranching}" stroke="${stroke}" stroke-width="2"/>
     <polygon points="11,12 203,24 268,52 268,88 203,116 11,128" fill="none" stroke="${accent}" stroke-opacity="${innerAlpha}" stroke-width="1"/>
     <path d="M18 36 L196 64 M18 70 L246 70 M18 104 L196 76" fill="none" stroke="${accent}" stroke-opacity="0.36" stroke-width="1.4"/>
     <circle cx="252" cy="70" r="4" fill="${accent}" fill-opacity="0.72"/>`,
    'multi_in_single_out'
  );

  // 11. Single-In / Multi-Out — Diverging prism router body
  const simoBody = wrapNodeSvg(
    `<polygon points="4,46 74,18 276,4 276,136 74,122 4,94" fill="${tokens.nodeBranching}" stroke="${stroke}" stroke-width="2"/>
     <polygon points="12,51 77,24 269,12 269,128 77,116 12,89" fill="none" stroke="${accent}" stroke-opacity="${innerAlpha}" stroke-width="1"/>
     <path d="M32 70 L252 34 M32 70 L252 70 M32 70 L252 106" fill="none" stroke="${accent}" stroke-opacity="0.36" stroke-width="1.4"/>
     <polygon points="28,64 36,70 28,76 20,70" fill="${accent}" fill-opacity="0.78"/>`,
    'single_in_multi_out'
  );

  // 12. Fan-Out — Parallel terraced broadcast manifold
  const fanOutBody = wrapNodeSvg(
    `<path d="M4 52 L54 52 L82 6 L276 6 L276 134 L82 134 L54 88 L4 88 Z" fill="${tokens.nodeBranching}" stroke="${stroke}" stroke-width="2"/>
     <path d="M11 58 L58 58 L86 13 L269 13 L269 127 L86 127 L58 82 L11 82 Z" fill="none" stroke="${accent}" stroke-opacity="${innerAlpha}" stroke-width="1"/>
     <line x1="92" y1="42" x2="256" y2="42" stroke="${accent}" stroke-opacity="0.32" stroke-width="1.2"/>
     <line x1="92" y1="70" x2="256" y2="70" stroke="${accent}" stroke-opacity="0.42" stroke-width="1.4"/>
     <line x1="92" y1="98" x2="256" y2="98" stroke="${accent}" stroke-opacity="0.32" stroke-width="1.2"/>`,
    'fan_out'
  );

  // 13. Object Variable — Twin-capped data cartridge capsule
  const objectVarBody = wrapNodeSvg(
    `<rect x="3" y="10" width="274" height="120" rx="60" fill="${tokens.nodeObject}" stroke="${stroke}" stroke-width="2"/>
     <rect x="10" y="17" width="260" height="106" rx="53" fill="none" stroke="${accent}" stroke-opacity="${innerAlpha}" stroke-width="1"/>
     <line x1="42" y1="20" x2="42" y2="120" stroke="${accent}" stroke-opacity="0.32" stroke-width="1.2"/>
     <line x1="238" y1="20" x2="238" y2="120" stroke="${accent}" stroke-opacity="0.32" stroke-width="1.2"/>`,
    'object_variable'
  );

  // 14. Field Break — Stepped split deconstructor frame with angled seam marks
  const fieldBreakBody = wrapNodeSvg(
    `<polygon points="10,4 134,4 144,14 154,4 270,4 277,14 277,126 270,136 154,136 144,126 134,136 10,136 3,126 3,14" fill="${tokens.nodeObject}" stroke="${stroke}" stroke-width="2"/>
     <rect x="10" y="11" width="260" height="118" rx="3" fill="none" stroke="${accent}" stroke-opacity="${innerAlpha}" stroke-width="1"/>
     <path d="M144 16 L138 56 L150 84 L144 124" fill="none" stroke="${accent}" stroke-opacity="0.28" stroke-width="1.4" stroke-dasharray="3 3"/>`,
    'field_break'
  );

  // 15. Eval Node — Shielded diamond-chevron gate frame
  const evalNodeBody = wrapNodeSvg(
    `<polygon points="140,2 276,30 264,114 140,138 16,114 4,30" fill="${tokens.nodeEval}" stroke="${stroke}" stroke-width="2"/>
     <polygon points="140,9 268,35 257,109 140,131 23,109 12,35" fill="none" stroke="${accent}" stroke-opacity="${innerAlpha}" stroke-width="1"/>
     <polygon points="140,18 248,70 140,122 32,70" fill="none" stroke="${accent}" stroke-opacity="${detailAlpha}" stroke-width="1"/>`,
    'eval_node'
  );

  // 16. Attached Capability — Compact socketed badge with right docking collar
  const attachedCapBody = wrapNodeSvg(
    `<path d="M12 4 L256 4 L276 26 L276 114 L256 136 L12 136 Q3 136 3 127 L3 13 Q3 4 12 4 Z" fill="${tokens.nodeCapability}" stroke="${stroke}" stroke-width="2"/>
     <path d="M15 10 L252 10 L269 29 L269 111 L252 130 L15 130 Q9 130 9 124 L9 16 Q9 10 15 10 Z" fill="none" stroke="${accent}" stroke-opacity="${innerAlpha}" stroke-width="1"/>
     <rect x="260" y="48" width="12" height="44" rx="2" fill="${accent}" fill-opacity="0.25" stroke="${accent}" stroke-opacity="0.65" stroke-width="1.2"/>`,
    'attached_capability'
  );

  // 17. Script Node — Recessed terminal frame with top header rail
  const scriptNodeBody = wrapNodeSvg(
    `<rect x="2" y="2" width="276" height="136" rx="3" fill="${tokens.nodeScript}" stroke="${stroke}" stroke-width="2"/>
     <rect x="2" y="2" width="276" height="22" fill="${accent}" fill-opacity="0.12"/>
     <line x1="2" y1="24" x2="278" y2="24" stroke="${accent}" stroke-opacity="0.48" stroke-width="1.2"/>
     ${makeRivets(accent, 11, 269, 13, 129)}`,
    'script_node'
  );

  // 18. Task Checklist — Tall architectural folio ledger with binding rail
  const checklistBody = wrapNodeSvg(
    `<rect x="2" y="2" width="276" height="136" rx="4" fill="${tokens.nodeSystem}" stroke="${stroke}" stroke-width="2"/>
     <rect x="2" y="2" width="12" height="136" fill="${accent}" fill-opacity="0.16"/>
     <line x1="14" y1="2" x2="14" y2="138" stroke="${accent}" stroke-opacity="0.48" stroke-width="1.4"/>
     <line x1="18" y1="30" x2="272" y2="30" stroke="${accent}" stroke-opacity="0.28" stroke-width="1"/>
     ${makeRivets(accent, 8, 268, 12, 128)}`,
    'task_checklist'
  );

  // Generic fallbacks (also unique)
  const defaultBody = wrapNodeSvg(
    `<rect x="2" y="2" width="276" height="136" rx="${isHex ? 2 : 5}" fill="${tokens.nodeSystem}" stroke="${stroke}" stroke-width="2"/>
     <rect x="7" y="7" width="266" height="126" rx="${isHex ? 1 : 3}" fill="none" stroke="${accent}" stroke-opacity="${innerAlpha}" stroke-width="1"/>
     ${makeCorners(accent)}
     ${makeRivets(accent)}`,
    'default'
  );

  const taskFallbackBody = wrapNodeSvg(
    `<polygon points="10,2 270,2 278,10 278,130 270,138 10,138 2,130 2,10" fill="${tokens.nodeCapability}" stroke="${stroke}" stroke-width="2"/>
     <rect x="8" y="8" width="264" height="124" rx="2" fill="none" stroke="${accent}" stroke-opacity="${innerAlpha}" stroke-width="1"/>`,
    'task'
  );

  const branchingFallbackBody = wrapNodeSvg(
    `<polygon points="18,4 262,4 276,70 262,136 18,136 4,70" fill="${tokens.nodeBranching}" stroke="${stroke}" stroke-width="2"/>
     <line x1="16" y1="70" x2="264" y2="70" stroke="${accent}" stroke-opacity="${innerAlpha}" stroke-width="1"/>`,
    'branching'
  );

  // UI Surfaces & Per-Graph Canvas Backdrops
  const tileFrame = isHex
    ? svgDataUri(
        `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 180 112" preserveAspectRatio="none">
          <polygon points="8,1.5 172,1.5 178.5,8 178.5,104 172,110.5 8,110.5 1.5,104 1.5,8" fill="${panelStrong}" stroke="${stroke}" stroke-width="1.5"/>
          <path d="M1.5 12V8L8 1.5h6M166 1.5h6l6.5 6.5v4M1.5 100v4l6.5 6.5h6M166 110.5h6l6.5-6.5v-4" fill="none" stroke="${accent}" stroke-opacity="0.72" stroke-width="2"/>
          <line x1="18" y1="6" x2="162" y2="6" stroke="${accent}" stroke-opacity="0.24" stroke-width="1"/>
        </svg>`
      )
    : svgDataUri(
        `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 180 112" preserveAspectRatio="none">
          <rect x="1.5" y="1.5" width="177" height="109" rx="4" fill="${panelStrong}" stroke="${stroke}" stroke-width="1.5"/>
          <rect x="4.5" y="4.5" width="171" height="103" rx="2.5" fill="none" stroke="${accent}" stroke-opacity="0.24" stroke-width="1"/>
          <path d="M1.5 10L10 1.5M170 1.5L178.5 10M1.5 102L10 110.5M170 110.5L178.5 102" stroke="${accent}" stroke-opacity="0.6" stroke-width="1.5"/>
          <line x1="18" y1="7" x2="162" y2="7" stroke="${accent}" stroke-opacity="0.22" stroke-width="1"/>
        </svg>`
      );

  const buttonFrame = isHex
    ? svgDataUri(
        `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 40" preserveAspectRatio="none">
          <polygon points="5,1.5 115,1.5 118.5,5 118.5,35 115,38.5 5,38.5 1.5,35 1.5,5" fill="${panelStrong}" stroke="${stroke}" stroke-width="1.5"/>
          <line x1="8" y1="3.5" x2="112" y2="3.5" stroke="${accent}" stroke-opacity="0.32" stroke-width="1"/>
        </svg>`
      )
    : svgDataUri(
        `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 40" preserveAspectRatio="none">
          <rect x="1.5" y="1.5" width="117" height="37" rx="3" fill="${panelStrong}" stroke="${stroke}" stroke-width="1.5"/>
          <line x1="6" y1="3.5" x2="114" y2="3.5" stroke="${accent}" stroke-opacity="0.3" stroke-width="1"/>
        </svg>`
      );

  const panelFrame = svgDataUri(
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 320 200" preserveAspectRatio="none">
      <rect x="1.5" y="1.5" width="317" height="197" rx="4" fill="${panel}" stroke="${stroke}" stroke-width="1.5"/>
      <rect x="4" y="4" width="312" height="192" rx="2.5" fill="none" stroke="${accent}" stroke-opacity="0.18" stroke-width="1"/>
      <path d="M2 16V2h14M304 2h14v14" fill="none" stroke="${accent}" stroke-opacity="0.5" stroke-width="1.5"/>
    </svg>`
  );

  const sectionFrame = svgDataUri(
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 160" preserveAspectRatio="none">
      <rect x="1.5" y="1.5" width="397" height="157" rx="4" fill="${panel}" stroke="${stroke}" stroke-width="1.5"/>
      <line x1="8" y1="3.5" x2="392" y2="3.5" stroke="${accent}" stroke-opacity="0.38" stroke-width="1.5"/>
    </svg>`
  );

  const topbarFrame = svgDataUri(
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1200 64" preserveAspectRatio="none">
      <rect x="0" y="0" width="1200" height="64" fill="${panel}"/>
      <line x1="0" y1="62.5" x2="1200" y2="62.5" stroke="${accent}" stroke-opacity="0.55" stroke-width="1.5"/>
      <line x1="0" y1="1.5" x2="1200" y2="1.5" stroke="${accent}" stroke-opacity="0.2" stroke-width="1"/>
    </svg>`
  );

  const toolbarFrame = svgDataUri(
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 480 48" preserveAspectRatio="none">
      <rect x="1.5" y="1.5" width="477" height="45" rx="3" fill="${panelStrong}" stroke="${stroke}" stroke-width="1.5"/>
      <line x1="12" y1="3.5" x2="468" y2="3.5" stroke="${accent}" stroke-opacity="0.32" stroke-width="1"/>
    </svg>`
  );

  const canvasDefaultBackdrop = svgDataUri(
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1200 800" preserveAspectRatio="xMidYMid slice" data-role="canvas" data-theme="${themeId}">
      <g fill="none" stroke="${accent}" stroke-opacity="${bgSubtleAlpha}" stroke-width="1">
        <circle cx="600" cy="400" r="240"/>
        <circle cx="600" cy="400" r="390" stroke-dasharray="6 10"/>
        <line x1="80" y1="400" x2="1120" y2="400"/>
        <line x1="600" y1="60" x2="600" y2="740"/>
      </g>
    </svg>`
  );

  const canvasVisionsBackdrop = svgDataUri(
    isHex
      ? `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1200 800" preserveAspectRatio="xMidYMid slice" data-role="canvas_visions" data-theme="${themeId}">
          <g fill="none" stroke="${accent}">
            <polygon points="600,70 960,260 960,540 600,730 240,540 240,260" stroke-opacity="${bgStrokeAlpha}" stroke-width="1.2"/>
            <polygon points="600,150 860,295 860,505 600,650 340,505 340,295" stroke-opacity="${bgSubtleAlpha}" stroke-width="1" stroke-dasharray="8 8"/>
            <path d="M40 620 Q340 500 600 540 T1160 440" stroke-opacity="${bgStrokeAlpha}" stroke-width="1.2"/>
            <path d="M40 700 Q360 570 620 610 T1160 520" stroke-opacity="${bgSubtleAlpha}" stroke-width="1"/>
            <line x1="600" y1="30" x2="600" y2="770" stroke-opacity="${bgSubtleAlpha}" stroke-width="1"/>
          </g>
        </svg>`
      : `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1200 800" preserveAspectRatio="xMidYMid slice" data-role="canvas_visions" data-theme="${themeId}">
          <g fill="none" stroke="${accent}">
            <circle cx="600" cy="420" r="190" stroke-opacity="${bgStrokeAlpha}" stroke-width="1.2"/>
            <circle cx="600" cy="420" r="320" stroke-opacity="${bgSubtleAlpha}" stroke-width="1" stroke-dasharray="10 8"/>
            <circle cx="600" cy="420" r="460" stroke-opacity="${bgSubtleAlpha}" stroke-width="1"/>
            <path d="M0 640 C280 510 520 560 760 490 C940 438 1080 410 1200 440" stroke-opacity="${bgStrokeAlpha}" stroke-width="1.2"/>
            <path d="M0 720 C300 595 540 630 800 565 C960 525 1090 505 1200 530" stroke-opacity="${bgSubtleAlpha}" stroke-width="1"/>
            <line x1="600" y1="40" x2="600" y2="760" stroke-opacity="${bgSubtleAlpha}" stroke-width="1"/>
          </g>
        </svg>`
  );

  const canvasSystemsBackdrop = svgDataUri(
    isHex
      ? `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1200 800" preserveAspectRatio="xMidYMid slice" data-role="canvas_systems" data-theme="${themeId}">
          <g fill="none" stroke="${accent}">
            <rect x="110" y="90" width="980" height="620" stroke-opacity="${bgSubtleAlpha}" stroke-width="1"/>
            <polygon points="360,180 840,180 940,280 940,520 840,620 360,620 260,520 260,280" stroke-opacity="${bgStrokeAlpha}" stroke-width="1.3"/>
            <line x1="110" y1="400" x2="1090" y2="400" stroke-opacity="${bgSubtleAlpha}" stroke-width="1" stroke-dasharray="6 8"/>
            <line x1="600" y1="90" x2="600" y2="710" stroke-opacity="${bgSubtleAlpha}" stroke-width="1" stroke-dasharray="6 8"/>
            <polygon points="180,140 240,140 260,160 260,220 240,240 180,240 160,220 160,160" stroke-opacity="${bgStrokeAlpha}" stroke-width="1"/>
            <polygon points="960,560 1020,560 1040,580 1040,640 1020,660 960,660 940,640 940,580" stroke-opacity="${bgStrokeAlpha}" stroke-width="1"/>
          </g>
        </svg>`
      : `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1200 800" preserveAspectRatio="xMidYMid slice" data-role="canvas_systems" data-theme="${themeId}">
          <g fill="none" stroke="${accent}">
            <rect x="90" y="80" width="1020" height="640" stroke-opacity="${bgSubtleAlpha}" stroke-width="1"/>
            <polygon points="380,160 820,160 920,260 920,540 820,640 380,640 280,540 280,260" stroke-opacity="${bgStrokeAlpha}" stroke-width="1.2"/>
            <line x1="90" y1="240" x2="1110" y2="240" stroke-opacity="${bgSubtleAlpha}" stroke-width="1"/>
            <line x1="90" y1="560" x2="1110" y2="560" stroke-opacity="${bgSubtleAlpha}" stroke-width="1"/>
            <line x1="340" y1="80" x2="340" y2="720" stroke-opacity="${bgSubtleAlpha}" stroke-width="1"/>
            <line x1="860" y1="80" x2="860" y2="720" stroke-opacity="${bgSubtleAlpha}" stroke-width="1"/>
            <path d="M120 140 h30 M135 125 v30 M1050 660 h30 M1065 645 v30" stroke-opacity="${bgStrokeAlpha}" stroke-width="1.4"/>
          </g>
        </svg>`
  );

  const canvasWorkflowsBackdrop = svgDataUri(
    isHex
      ? `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1200 800" preserveAspectRatio="xMidYMid slice" data-role="canvas_workflows" data-theme="${themeId}">
          <g fill="none" stroke="${accent}">
            <path d="M0 190 H420 L480 250 H1200" stroke-opacity="${bgStrokeAlpha}" stroke-width="1.2"/>
            <path d="M0 400 H1200" stroke-opacity="${bgSubtleAlpha}" stroke-width="1" stroke-dasharray="10 8"/>
            <path d="M0 610 H720 L780 550 H1200" stroke-opacity="${bgStrokeAlpha}" stroke-width="1.2"/>
            <polyline points="260,178 274,190 260,202" stroke-opacity="${bgStrokeAlpha}" stroke-width="1.3"/>
            <polyline points="590,388 604,400 590,412" stroke-opacity="${bgStrokeAlpha}" stroke-width="1.3"/>
            <polyline points="920,538 934,550 920,562" stroke-opacity="${bgStrokeAlpha}" stroke-width="1.3"/>
          </g>
        </svg>`
      : `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1200 800" preserveAspectRatio="xMidYMid slice" data-role="canvas_workflows" data-theme="${themeId}">
          <g fill="none" stroke="${accent}">
            <path d="M0 200 H360 Q410 200 440 245 T520 290 H1200" stroke-opacity="${bgStrokeAlpha}" stroke-width="1.2"/>
            <path d="M0 400 H1200" stroke-opacity="${bgSubtleAlpha}" stroke-width="1" stroke-dasharray="12 8"/>
            <path d="M0 600 H660 Q710 600 740 555 T820 510 H1200" stroke-opacity="${bgStrokeAlpha}" stroke-width="1.2"/>
            <polyline points="240,188 254,200 240,212" stroke-opacity="${bgStrokeAlpha}" stroke-width="1.3"/>
            <polyline points="600,388 614,400 600,412" stroke-opacity="${bgStrokeAlpha}" stroke-width="1.3"/>
            <polyline points="940,498 954,510 940,522" stroke-opacity="${bgStrokeAlpha}" stroke-width="1.3"/>
          </g>
        </svg>`
  );

  const buildAgentSpriteSheet = (kind: 'unbound' | 'bound') => {
    const frames: string[] = [];
    const bodyFill = kind === 'unbound' ? tokens.canvasPanelStrong : tokens.nodeCapability;
    const coreColor = kind === 'unbound' ? accent : tokens.edgeSelected;
    for (let row = 0; row < 4; row += 1) {
      const rowColor = row === 2 ? '#34D399' : row === 3 ? '#F87171' : coreColor;
      for (let col = 0; col < 4; col += 1) {
        const ox = col * 64;
        const oy = row * 64;
        const dy = row === 1 ? (col % 2 === 0 ? -3 : 3) : 0;
        const pulseR = row === 1 ? 22 + col * 2 : 20;
        const ringOp = row === 1 ? (0.45 - col * 0.08).toFixed(2) : '0.25';
        const rot = col * 22;
        if (kind === 'unbound') {
          const shape = isHex
            ? `<polygon points="32,12 50,24 44,48 20,48 14,24" fill="${bodyFill}" stroke="${stroke}" stroke-width="2"/>`
            : `<circle cx="32" cy="32" r="16" fill="${bodyFill}" stroke="${stroke}" stroke-width="2"/>`;
          frames.push(
            `<g transform="translate(${ox},${oy + dy})">
              <circle cx="32" cy="32" r="${pulseR}" fill="none" stroke="${rowColor}" stroke-opacity="${ringOp}" stroke-width="1.5" stroke-dasharray="4 3"/>
              ${shape}
              <g transform="rotate(${rot} 32 32)">
                <polygon points="32,19 36,32 32,45 28,32" fill="${rowColor}" fill-opacity="0.9"/>
              </g>
              <circle cx="32" cy="32" r="4" fill="${tokens.nodeText}"/>
            </g>`
          );
        } else {
          const hull = isHex
            ? `<polygon points="16,14 48,14 54,32 48,50 16,50 10,32" fill="${bodyFill}" stroke="${rowColor}" stroke-width="2.2"/>`
            : `<rect x="13" y="14" width="38" height="36" rx="8" fill="${bodyFill}" stroke="${rowColor}" stroke-width="2.2"/>`;
          frames.push(
            `<g transform="translate(${ox},${oy + dy})">
              <rect x="6" y="6" width="52" height="52" rx="${isHex ? 4 : 12}" fill="none" stroke="${rowColor}" stroke-opacity="${ringOp}" stroke-width="1.5"/>
              ${hull}
              <rect x="21" y="25" width="22" height="10" rx="2" fill="${tokens.canvas}" stroke="${rowColor}" stroke-width="1.2"/>
              <circle cx="${26 + col * 3}" cy="30" r="2.6" fill="${rowColor}"/>
              <circle cx="38" cy="30" r="2.2" fill="${tokens.nodeText}" fill-opacity="0.8"/>
              <line x1="22" y1="42" x2="42" y2="42" stroke="${rowColor}" stroke-width="2" stroke-linecap="round"/>
            </g>`
          );
        }
      }
    }
    return svgDataUri(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 256 256" data-role="${kind}_agent" data-theme="${themeId}">${frames.join('')}</svg>`);
  };

  const spaceBackdrop = svgDataUri(
    mode === 'light'
      ? `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1200 800" preserveAspectRatio="xMidYMid slice" data-role="space_backdrop" data-theme="${themeId}">
          <defs>
            <radialGradient id="neb1" cx="28%" cy="32%" r="55%">
              <stop offset="0%" stop-color="${accent}" stop-opacity="0.14"/>
              <stop offset="100%" stop-color="${tokens.canvas}" stop-opacity="0"/>
            </radialGradient>
            <radialGradient id="neb2" cx="76%" cy="68%" r="50%">
              <stop offset="0%" stop-color="${tokens.edge}" stop-opacity="0.12"/>
              <stop offset="100%" stop-color="${tokens.canvas}" stop-opacity="0"/>
            </radialGradient>
          </defs>
          <rect width="1200" height="800" fill="${tokens.canvas}"/>
          <rect width="1200" height="800" fill="url(#neb1)"/>
          <rect width="1200" height="800" fill="url(#neb2)"/>
        </svg>`
      : `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1200 800" preserveAspectRatio="xMidYMid slice" data-role="space_backdrop" data-theme="${themeId}">
          <defs>
            <linearGradient id="sky" x1="0%" y1="0%" x2="0%" y2="100%">
              <stop offset="0%" stop-color="#040711"/>
              <stop offset="55%" stop-color="${tokens.canvas}"/>
              <stop offset="100%" stop-color="#060913"/>
            </linearGradient>
            <radialGradient id="neb1" cx="24%" cy="28%" r="52%">
              <stop offset="0%" stop-color="${accent}" stop-opacity="0.18"/>
              <stop offset="100%" stop-color="#040711" stop-opacity="0"/>
            </radialGradient>
            <radialGradient id="neb2" cx="78%" cy="70%" r="48%">
              <stop offset="0%" stop-color="${tokens.edge}" stop-opacity="0.14"/>
              <stop offset="100%" stop-color="#040711" stop-opacity="0"/>
            </radialGradient>
          </defs>
          <rect width="1200" height="800" fill="url(#sky)"/>
          <rect width="1200" height="800" fill="url(#neb1)"/>
          <rect width="1200" height="800" fill="url(#neb2)"/>
        </svg>`
  );

  return {
    'node-body:default': defaultBody,
    'node-body:task': taskFallbackBody,
    'node-body:branching': branchingFallbackBody,
    'node-body:vision': visionBody,
    'node-body:goal': goalBody,
    'node-body:agent_task': agentTaskBody,
    'node-body:human_task': humanTaskBody,
    'node-body:system': systemBody,
    'node-body:subsystem': subsystemBody,
    'node-body:capability': capabilityBody,
    'node-body:capability_aspect': capabilityAspectBody,
    'node-body:sub_workflow': subWorkflowBody,
    'node-body:multi_in_single_out': misoBody,
    'node-body:single_in_multi_out': simoBody,
    'node-body:fan_out': fanOutBody,
    'node-body:object_variable': objectVarBody,
    'node-body:field_break': fieldBreakBody,
    'node-body:eval_node': evalNodeBody,
    'node-body:attached_capability': attachedCapBody,
    'node-body:script_node': scriptNodeBody,
    'node-body:task_checklist': checklistBody,
    'ui:tile': tileFrame,
    'ui:button': buttonFrame,
    'ui:panel': panelFrame,
    'ui:section': sectionFrame,
    'ui:topbar': topbarFrame,
    'ui:toolbar': toolbarFrame,
    'ui:canvas': canvasDefaultBackdrop,
    'ui:canvas_visions': canvasVisionsBackdrop,
    'ui:canvas_systems': canvasSystemsBackdrop,
    'ui:canvas_workflows': canvasWorkflowsBackdrop,
    'ui:space_backdrop': spaceBackdrop,
    'icon:unbound_agent': buildAgentSpriteSheet('unbound'),
    'icon:bound_agent': buildAgentSpriteSheet('bound'),
  };
}

export function deriveThemeTokensFromId(id: string, mode: ATAXThemeMode): ATAXThemeTokens {
  const seed = hashThemeId(id);
  const hue = seed % 360;
  const hue2 = (hue + 38) % 360;
  const hue3 = (hue + 210) % 360;
  const fontPack = selectFontPackForTheme(id);

  if (mode === 'light') {
    return enforceThemeTokensRules(
      {
        canvas: hslToHex(hue, 20, 93),
        canvasPanel: hslToHex(hue, 22, 95),
        canvasPanelStrong: hslToHex(hue, 18, 88),
        grid: `hsla(${hue}, 24%, 25%, 0.11)`,
        text: hslToHex((hue + 180) % 360, 24, 17),
        textMuted: hslToHex((hue + 180) % 360, 16, 36),
        nodeText: hslToHex((hue + 180) % 360, 24, 17),
        nodeMuted: hslToHex((hue + 180) % 360, 16, 36),
        nodeBorder: hslToHex(hue, 18, 65),
        nodeBorderSelected: hslToHex(hue, 32, 42),
        edge: hslToHex(hue, 32, 44),
        edgeSelected: hslToHex(hue, 34, 48),
        handle: hslToHex(hue, 32, 46),
        handleBorder: hslToHex(hue, 20, 93),
        accent: hslToHex(hue, 32, 46),
        accentSoft: `hsla(${hue}, 32%, 46%, 0.16)`,
        nodeSystem: hslToHex(hue, 22, 87),
        nodeSubsystem: hslToHex(hue2, 20, 86),
        nodeBranching: hslToHex(hue3, 20, 87),
        nodeObject: hslToHex((hue + 145) % 360, 20, 86),
        nodeEval: hslToHex((hue + 275) % 360, 20, 87),
        nodeCapability: hslToHex(hue, 24, 88),
        nodeScript: hslToHex((hue + 160) % 360, 18, 85),
        nodeAnnotation: hslToHex(hue2, 22, 88),
        shadow: '0 6px 20px rgba(24, 24, 28, 0.14)',
        radius: '3px',
        fontDisplay: fontPack.display,
        fontBody: fontPack.body,
        fontMono: fontPack.mono,
      },
      'light'
    );
  }

  return enforceThemeTokensRules(
    {
      canvas: hslToHex(hue, 22, 8),
      canvasPanel: hslToHex(hue, 20, 11),
      canvasPanelStrong: hslToHex(hue, 18, 15),
      grid: `hsla(${hue}, 28%, 70%, 0.10)`,
      text: hslToHex((hue + 180) % 360, 22, 90),
      textMuted: hslToHex((hue + 180) % 360, 16, 70),
      nodeText: hslToHex((hue + 180) % 360, 22, 91),
      nodeMuted: hslToHex((hue + 180) % 360, 16, 72),
      nodeBorder: hslToHex(hue, 22, 36),
      nodeBorderSelected: hslToHex(hue, 32, 64),
      edge: hslToHex(hue, 30, 56),
      edgeSelected: hslToHex(hue, 34, 68),
      handle: hslToHex(hue, 32, 60),
      handleBorder: hslToHex(hue, 22, 14),
      accent: hslToHex(hue, 32, 60),
      accentSoft: `hsla(${hue}, 32%, 60%, 0.20)`,
      nodeSystem: hslToHex(hue, 24, 15),
      nodeSubsystem: hslToHex(hue2, 22, 15),
      nodeBranching: hslToHex(hue3, 22, 16),
      nodeObject: hslToHex((hue + 145) % 360, 22, 15),
      nodeEval: hslToHex((hue + 275) % 360, 22, 16),
      nodeCapability: hslToHex(hue, 22, 16),
      nodeScript: hslToHex((hue + 160) % 360, 20, 14),
      nodeAnnotation: hslToHex(hue2, 20, 16),
      shadow: '0 8px 24px rgba(0, 0, 0, 0.44)',
      radius: '3px',
      fontDisplay: fontPack.display,
      fontBody: fontPack.body,
      fontMono: fontPack.mono,
    },
    'dark'
  );
}

export const ATAX_THEMES: Record<ATAXThemeId, ATAXThemeDefinition> = {
  aurelkeep: {
    id: 'aurelkeep',
    mode: 'dark',
    fontPack: ATAX_FONT_PACKS.aurelkeep,
    label: 'AURELKEEP',
    description: 'Pastel fortress stone, muted cool slate ink and desaturated warm sand',
    spriteIcons: {
      vision: 'vision-beacon', goal: 'goal-flag', task: 'agent-bot', agent_task: 'agent-bot',
      human_task: 'human-engineer', system: 'system-core', subsystem: 'gear-engine', capability: 'magic-orb',
      capability_aspect: 'gear-engine', sub_workflow: 'starship-craft', object_variable: 'star-coin',
      field_break: 'gear-engine', eval_node: 'eval-shield', attached_capability: 'magic-orb', script_node: 'flame-forge',
      task_checklist: 'goal-flag', multi_in_single_out: 'cyber-crawler', single_in_multi_out: 'wing-drone',
      fan_out: 'starship-craft', worksocket_task: 'explorer-bot', worksocket_agent_task: 'agent-bot',
      worksocket_human_task: 'human-engineer', worksocket_coord_task: 'wing-drone', worksocket_worker: 'cyber-crawler',
      capability_tile: 'magic-orb', unbound_agent: 'explorer-bot', bound_agent: 'agent-bot',
    },
    tokens: enforceThemeTokensRules(
      {
        canvas: '#161210',
        canvasPanel: '#1D1814',
        canvasPanelStrong: '#26201B',
        grid: 'rgba(173, 152, 126, 0.10)',
        text: '#DCE4EC',
        textMuted: '#A1ACB6',
        nodeText: '#DEE6EE',
        nodeMuted: '#A8B2BC',
        nodeBorder: '#695C4E',
        nodeBorderSelected: '#C4AE84',
        edge: '#9E8863',
        edgeSelected: '#CDB992',
        handle: '#B8A074',
        handleBorder: '#26201B',
        accent: '#B8A074',
        accentSoft: 'rgba(184, 160, 116, 0.20)',
        nodeSystem: '#2F2720',
        nodeSubsystem: '#2A231E',
        nodeBranching: '#322921',
        nodeObject: '#28231E',
        nodeEval: '#2B2430',
        nodeCapability: '#2C251F',
        nodeScript: '#221E1A',
        nodeAnnotation: '#322A22',
        shadow: '0 8px 24px rgba(0, 0, 0, 0.44)',
        radius: '3px',
        fontDisplay: ATAX_FONT_PACKS.aurelkeep.display,
        fontBody: ATAX_FONT_PACKS.aurelkeep.body,
        fontMono: ATAX_FONT_PACKS.aurelkeep.mono,
      },
      'dark'
    ),
  },
  hexcraft: {
    id: 'hexcraft',
    mode: 'dark',
    fontPack: ATAX_FONT_PACKS.hexcraft,
    label: 'HEXCRAFT',
    description: 'Pastel slate-charcoal, muted copper mist and complementary cool ink',
    spriteIcons: {
      vision: 'magic-orb', goal: 'star-coin', task: 'cyber-crawler', agent_task: 'cyber-crawler',
      human_task: 'human-engineer', system: 'gear-engine', subsystem: 'flame-forge', capability: 'magic-orb',
      capability_aspect: 'eval-shield', sub_workflow: 'starship-craft', object_variable: 'star-coin',
      field_break: 'flame-forge', eval_node: 'eval-shield', attached_capability: 'magic-orb', script_node: 'flame-forge',
      task_checklist: 'goal-flag', multi_in_single_out: 'wing-drone', single_in_multi_out: 'cyber-crawler',
      fan_out: 'starship-craft', worksocket_task: 'explorer-bot', worksocket_agent_task: 'cyber-crawler',
      worksocket_human_task: 'human-engineer', worksocket_coord_task: 'wing-drone', worksocket_worker: 'gear-engine',
      capability_tile: 'magic-orb', unbound_agent: 'wing-drone', bound_agent: 'cyber-crawler',
    },
    tokens: enforceThemeTokensRules(
      {
        canvas: '#141210',
        canvasPanel: '#1C1916',
        canvasPanelStrong: '#26211B',
        grid: 'rgba(182, 164, 138, 0.09)',
        text: '#DBE3EA',
        textMuted: '#9EA8B1',
        nodeText: '#DEE6ED',
        nodeMuted: '#A5B0BA',
        nodeBorder: '#655A4D',
        nodeBorderSelected: '#C6A87E',
        edge: '#A98566',
        edgeSelected: '#CEAE8D',
        handle: '#BA9472',
        handleBorder: '#26211B',
        accent: '#BA9472',
        accentSoft: 'rgba(186, 148, 114, 0.18)',
        nodeSystem: '#2E2821',
        nodeSubsystem: '#27231E',
        nodeBranching: '#312821',
        nodeObject: '#28231E',
        nodeEval: '#2A242B',
        nodeCapability: '#2C2720',
        nodeScript: '#221F1B',
        nodeAnnotation: '#2F2821',
        shadow: '0 7px 22px rgba(0, 0, 0, 0.44)',
        radius: '2px',
        fontDisplay: ATAX_FONT_PACKS.hexcraft.display,
        fontBody: ATAX_FONT_PACKS.hexcraft.body,
        fontMono: ATAX_FONT_PACKS.hexcraft.mono,
      },
      'dark'
    ),
  },
  'verdant-grove': {
    id: 'verdant-grove',
    mode: 'dark',
    fontPack: CURATED_THEME_PACKS['verdant-grove'].fontPack,
    label: CURATED_THEME_PACKS['verdant-grove'].label,
    description: CURATED_THEME_PACKS['verdant-grove'].description,
    spriteIcons: DEFAULT_NODE_SPRITE_ICONS,
    tokens: CURATED_THEME_PACKS['verdant-grove'].tokens.dark,
    tokensByMode: CURATED_THEME_PACKS['verdant-grove'].tokens,
  },
  'nordic-fjord': {
    id: 'nordic-fjord',
    mode: 'dark',
    fontPack: CURATED_THEME_PACKS['nordic-fjord'].fontPack,
    label: CURATED_THEME_PACKS['nordic-fjord'].label,
    description: CURATED_THEME_PACKS['nordic-fjord'].description,
    spriteIcons: DEFAULT_NODE_SPRITE_ICONS,
    tokens: CURATED_THEME_PACKS['nordic-fjord'].tokens.dark,
    tokensByMode: CURATED_THEME_PACKS['nordic-fjord'].tokens,
  },
};

interface ATAXThemeContextValue {
  themeId: ATAXThemeId;
  mode: ATAXThemeMode;
  theme: ATAXThemeDefinition;
  availableThemes: ATAXThemeDefinition[];
  setThemeId: (themeId: ATAXThemeId) => void;
  setMode: (mode: ATAXThemeMode) => void;
  refreshThemes: () => Promise<void>;
}

const ATAXThemeContext = createContext<ATAXThemeContextValue | null>(null);

const STORAGE_KEY = 'atax.ui.theme';
const MODE_STORAGE_KEY = 'atax.ui.mode';

function readStoredTheme(): ATAXThemeId {
  if (typeof window === 'undefined') return 'aurelkeep';
  const value = window.localStorage.getItem(STORAGE_KEY);
  return value?.trim() || 'aurelkeep';
}

function readStoredMode(): ATAXThemeMode {
  if (typeof window === 'undefined') return 'dark';
  return window.localStorage.getItem(MODE_STORAGE_KEY) === 'light' ? 'light' : 'dark';
}

function remoteThemeDefinition(pack: {
  id: string;
  label: string;
  description?: string;
  modes: ATAXThemeMode[];
  fontPack?: ATAXFontPack;
  tokens?: Record<ATAXThemeMode, ATAXThemeTokens>;
  modeAssets?: Record<ATAXThemeMode, Record<string, string>>;
  assetUrls?: Record<string, string>;
  assets: Array<{ mode: ATAXThemeMode; kind: 'node-body' | 'icon' | 'ui' | 'font'; role: string; url: string }>;
}): ATAXThemeDefinition {
  const bundled = ATAX_THEMES[pack.id];
  const modeAssets: Record<ATAXThemeMode, Record<string, string>> = {
    light: { ...(pack.modeAssets?.light || {}) },
    dark: { ...(pack.modeAssets?.dark || {}) },
  };
  for (const asset of pack.assets) {
    modeAssets[asset.mode][`${asset.kind}:${asset.role}`] = asset.url;
  }
  const preferredMode: ATAXThemeMode = pack.modes.includes('dark') ? 'dark' : 'light';
  const activeAssets =
    Object.keys(modeAssets[preferredMode]).length > 0
      ? modeAssets[preferredMode]
      : Object.keys(modeAssets[preferredMode === 'dark' ? 'light' : 'dark']).length > 0
        ? modeAssets[preferredMode === 'dark' ? 'light' : 'dark']
        : pack.assetUrls || {};
  const serverTokensByMode =
    pack.tokens?.dark && pack.tokens?.light ? pack.tokens : undefined;

  if (bundled) {
    return {
      ...bundled,
      id: pack.id,
      label: pack.label,
      description: pack.description || bundled.description,
      fontPack: pack.fontPack || bundled.fontPack,
      mode: preferredMode,
      tokens: serverTokensByMode?.[preferredMode] || bundled.tokens,
      tokensByMode: serverTokensByMode || bundled.tokensByMode,
      modeAssets,
      assetUrls: activeAssets,
    };
  }

  return {
    id: pack.id,
    label: pack.label,
    description: pack.description || `Supabase theme pack: ${pack.label}`,
    mode: preferredMode,
    fontPack: pack.fontPack || selectFontPackForTheme(pack.id),
    isDerived: !serverTokensByMode,
    spriteIcons: DEFAULT_NODE_SPRITE_ICONS,
    tokens: serverTokensByMode?.[preferredMode] || deriveThemeTokensFromId(pack.id, preferredMode),
    tokensByMode: serverTokensByMode,
    modeAssets,
    assetUrls: activeAssets,
  };
}

export function applyModeToTheme(
  theme: ATAXThemeDefinition,
  mode: ATAXThemeMode
): ATAXThemeDefinition {
  const modeSpecificAssets = theme.modeAssets?.[mode];
  const fallbackAssets = theme.modeAssets?.[mode === 'dark' ? 'light' : 'dark'];
  const remoteAssets =
    modeSpecificAssets && Object.keys(modeSpecificAssets).length > 0
      ? modeSpecificAssets
      : fallbackAssets && Object.keys(fallbackAssets).length > 0
        ? fallbackAssets
        : theme.assetUrls || {};

  const rawTokens: ATAXThemeTokens = theme.tokensByMode?.[mode]
    ? theme.tokensByMode[mode]
    : theme.isDerived
      ? deriveThemeTokensFromId(theme.id, mode)
      : mode === 'dark'
      ? theme.tokens
      : {
          ...theme.tokens,
          canvas: '#EFECE6',
          canvasPanel: '#F5F2EC',
          canvasPanelStrong: '#E7E1D6',
          grid: 'rgba(76, 66, 54, 0.10)',
          text: '#232D36',
          textMuted: '#58626B',
          nodeText: '#232D36',
          nodeMuted: '#58626B',
          nodeBorder: '#B4A999',
          nodeBorderSelected: '#8F7A5D',
          edge: '#967F61',
          edgeSelected: '#A68B66',
          handle: '#9C8362',
          handleBorder: '#EFECE6',
          accent: '#9C8362',
          accentSoft: 'rgba(156, 131, 98, 0.16)',
          nodeSystem: '#E8E2D7',
          nodeSubsystem: '#E5DFD4',
          nodeBranching: '#E9E2D6',
          nodeObject: '#E5E0D5',
          nodeEval: '#E4DEE6',
          nodeCapability: '#E7E1D6',
          nodeScript: '#E0DBD1',
          nodeAnnotation: '#E8E1D5',
          shadow: '0 5px 18px rgba(45, 35, 25, 0.14)',
        };

  const nextTokens = enforceThemeTokensRules(rawTokens, mode);
  const bundledAssets = buildBundledBodyAssets(theme.id, nextTokens, mode);
  const spaceBackdrop: ATAXSpaceBackdropSpec = theme.spaceBackdrop || {
    style: 'starfield',
    skyTop: mode === 'light' ? nextTokens.canvasPanel : '#040711',
    skyBottom: mode === 'light' ? nextTokens.canvas : nextTokens.canvas,
    nebulaAccent: nextTokens.accent,
    starColor: mode === 'light' ? nextTokens.textMuted : '#E2E8F0',
    starCount: 160,
  };
  return {
    ...theme,
    mode,
    spaceBackdrop,
    tokens: nextTokens,
    assetUrls: {
      ...bundledAssets,
      ...remoteAssets,
    },
  };
}

export function resolveThemedNodeColor(
  customBodyColor: string | undefined,
  legacyDefault: string,
  themeTokenColor: string
): string {
  if (customBodyColor && customBodyColor.toLowerCase() !== legacyDefault.toLowerCase()) {
    return customBodyColor;
  }
  return themeTokenColor;
}

export function clampThemeNodeFill(color: string): string {
  return clampPastelColor(color, MAX_THEME_SATURATION);
}

export function ATAXThemeProvider({ children }: { children: React.ReactNode }) {
  const [themeId, setThemeIdState] = useState<ATAXThemeId>(readStoredTheme);
  const [mode, setModeState] = useState<ATAXThemeMode>(readStoredMode);
  const [remoteThemes, setRemoteThemes] = useState<ATAXThemeDefinition[]>([]);

  const refreshThemes = async () => {
    try {
      const response = await fetch('/api/settings/themes', { cache: 'no-store' });
      if (!response.ok) return;
      const payload = (await response.json()) as {
        themes?: Array<{
          id: string;
          label: string;
          description?: string;
          modes: ATAXThemeMode[];
          fontPack?: ATAXFontPack;
          tokens?: Record<ATAXThemeMode, ATAXThemeTokens>;
          modeAssets?: Record<ATAXThemeMode, Record<string, string>>;
          assetUrls?: Record<string, string>;
          assets: Array<{ mode: ATAXThemeMode; kind: 'node-body' | 'icon' | 'ui' | 'font'; role: string; url: string }>;
        }>;
      };
      setRemoteThemes(
        Array.isArray(payload.themes) ? payload.themes.map(remoteThemeDefinition) : []
      );
    } catch {
      // Bundled themes remain the deterministic fallback when Storage is unavailable.
    }
  };

  useEffect(() => {
    void refreshThemes();
  }, []);

  const availableThemes = useMemo(() => {
    const merged = new Map<string, ATAXThemeDefinition>();
    for (const theme of Object.values(ATAX_THEMES)) merged.set(theme.id, theme);
    for (const theme of remoteThemes) merged.set(theme.id, theme);
    return [...merged.values()];
  }, [remoteThemes]);

  const selectedBase = availableThemes.find((candidate) => candidate.id === themeId)
    || ATAX_THEMES.aurelkeep;
  const theme = useMemo(() => applyModeToTheme(selectedBase, mode), [selectedBase, mode]);

  const setThemeId = (next: ATAXThemeId) => {
    setThemeIdState(next);
    window.localStorage.setItem(STORAGE_KEY, next);
  };

  const setMode = (next: ATAXThemeMode) => {
    setModeState(next);
    window.localStorage.setItem(MODE_STORAGE_KEY, next);
  };

  useEffect(() => {
    const root = document.documentElement;
    root.dataset.ataxTheme = theme.id;
    root.dataset.ataxMode = mode;
    root.style.colorScheme = mode;

    const head = document.head;
    if (head && theme.fontPack?.googleFontsUrl) {
      let fontLink = head.querySelector<HTMLLinkElement>('link#atax-theme-fonts');
      if (!fontLink) {
        fontLink = document.createElement('link');
        fontLink.id = 'atax-theme-fonts';
        fontLink.rel = 'stylesheet';
        head.appendChild(fontLink);
      }
      if (fontLink.href !== theme.fontPack.googleFontsUrl) {
        fontLink.href = theme.fontPack.googleFontsUrl;
      }
    }

    const remoteFontCss: string[] = [];
    const fontOverrides: Partial<Record<'display' | 'body' | 'mono', string>> = {};
    for (const role of ['display', 'body', 'mono'] as const) {
      const fontUrl = theme.assetUrls?.[`font:${role}`];
      if (fontUrl) {
        const family = `ATAXThemeFont-${theme.id}-${mode}-${role}`;
        remoteFontCss.push(
          `@font-face { font-family: '${family}'; src: url('${fontUrl}'); font-display: swap; }`
        );
        fontOverrides[role] = `'${family}', `;
      }
    }
    if (head) {
      let fontStyle = head.querySelector<HTMLStyleElement>('style#atax-theme-font-faces');
      if (remoteFontCss.length > 0) {
        if (!fontStyle) {
          fontStyle = document.createElement('style');
          fontStyle.id = 'atax-theme-font-faces';
          head.appendChild(fontStyle);
        }
        fontStyle.textContent = remoteFontCss.join('\n');
      } else if (fontStyle) {
        fontStyle.textContent = '';
      }
    }

    const displayFont = `${fontOverrides.display || ''}${theme.tokens.fontDisplay}`;
    const bodyFont = `${fontOverrides.body || ''}${theme.tokens.fontBody}`;
    const monoFont = `${fontOverrides.mono || ''}${theme.tokens.fontMono}`;
    const canvasRgb = hexToRgb(theme.tokens.canvas) || (mode === 'light' ? { r: 239, g: 236, b: 230 } : { r: 22, g: 18, b: 16 });

    const entries: Record<string, string> = {
      '--atax-theme-canvas': theme.tokens.canvas,
      '--atax-theme-canvas-panel': theme.tokens.canvasPanel,
      '--atax-theme-canvas-panel-strong': theme.tokens.canvasPanelStrong,
      '--atax-theme-grid': theme.tokens.grid,
      '--atax-theme-text': theme.tokens.text,
      '--atax-theme-text-muted': theme.tokens.textMuted,
      '--atax-theme-node-text': theme.tokens.nodeText,
      '--atax-theme-node-muted': theme.tokens.nodeMuted,
      '--atax-theme-node-border': theme.tokens.nodeBorder,
      '--atax-theme-node-border-selected': theme.tokens.nodeBorderSelected,
      '--atax-theme-edge': theme.tokens.edge,
      '--atax-theme-edge-selected': theme.tokens.edgeSelected,
      '--atax-theme-handle': theme.tokens.handle,
      '--atax-theme-handle-border': theme.tokens.handleBorder,
      '--atax-theme-accent': theme.tokens.accent,
      '--atax-theme-accent-soft': theme.tokens.accentSoft,
      '--atax-theme-node-system': theme.tokens.nodeSystem,
      '--atax-theme-node-subsystem': theme.tokens.nodeSubsystem,
      '--atax-theme-node-branching': theme.tokens.nodeBranching,
      '--atax-theme-node-object': theme.tokens.nodeObject,
      '--atax-theme-node-eval': theme.tokens.nodeEval,
      '--atax-theme-node-capability': theme.tokens.nodeCapability,
      '--atax-theme-node-script': theme.tokens.nodeScript,
      '--atax-theme-node-annotation': theme.tokens.nodeAnnotation,
      '--atax-theme-shadow': theme.tokens.shadow,
      '--atax-theme-radius': theme.tokens.radius,
      '--atax-theme-font-display': displayFont,
      '--atax-theme-font-body': bodyFont,
      '--atax-theme-font-mono': monoFont,
      '--font-display': displayFont,
      '--font-sans': bodyFont,
      '--font-mono': monoFont,
      '--atax-theme-minimap-mask': `rgba(${canvasRgb.r}, ${canvasRgb.g}, ${canvasRgb.b}, 0.72)`,
    };

    for (const [key, value] of Object.entries(entries)) root.style.setProperty(key, value);

    for (const prop of Array.from(root.style)) {
      if (prop.startsWith('--atax-theme-asset-')) {
        root.style.removeProperty(prop);
      }
    }

    for (const [key, url] of Object.entries(theme.assetUrls || {})) {
      const cssKey = key.replace(/[^a-z0-9_-]/gi, '-');
      root.style.setProperty(`--atax-theme-asset-${cssKey}`, `url("${url}")`);
    }
  }, [theme, mode]);

  const value = useMemo(
    () => ({ themeId, mode, theme, availableThemes, setThemeId, setMode, refreshThemes }),
    [themeId, mode, theme, availableThemes]
  );

  return <ATAXThemeContext.Provider value={value}>{children}</ATAXThemeContext.Provider>;
}

export function useATAXTheme(): ATAXThemeContextValue {
  const context = useContext(ATAXThemeContext);
  if (!context) throw new Error('useATAXTheme must be used inside ATAXThemeProvider');
  return context;
}
