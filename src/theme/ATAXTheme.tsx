import React, { createContext, useContext, useEffect, useMemo, useState } from 'react';
import { DEFAULT_NODE_SPRITE_ICONS, type SpriteIconPackId, type SpriteRoleKey } from '../utils/spriteIcons';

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

export interface ATAXThemeDefinition {
  mode: ATAXThemeMode;
  fontPack: ATAXFontPack;
  assetUrls?: Record<string, string>;
  modeAssets?: Record<ATAXThemeMode, Record<string, string>>;
  isDerived?: boolean;
  id: ATAXThemeId;
  label: string;
  description: string;
  spriteIcons: Partial<Record<SpriteRoleKey, SpriteIconPackId>>;
  tokens: ATAXThemeTokens;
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
  const stroke = tokens.nodeBorder;
  const accent = tokens.accent;
  const panel = tokens.canvasPanel;
  const panelStrong = tokens.canvasPanelStrong;
  const innerAlpha = mode === 'light' ? '0.28' : '0.32';
  const cornerAlpha = mode === 'light' ? '0.75' : '0.85';

  const makeNodeBody = (fillColor: string, accentOverride?: string) => {
    const edgeAccent = accentOverride || accent;
    return isHex
      ? svgDataUri(
          `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 280 140" preserveAspectRatio="none">
            <polygon points="14,2 266,2 278,14 278,126 266,138 14,138 2,126 2,14" fill="${fillColor}" stroke="${stroke}" stroke-width="2"/>
            <polygon points="18,7 262,7 273,18 273,122 262,133 18,133 7,122 7,18" fill="none" stroke="${edgeAccent}" stroke-opacity="${innerAlpha}" stroke-width="1"/>
            <path d="M2 22V14L14 2h12M254 2h12l12 12v8M2 118v8l12 12h12M254 138h12l12-12v-8" fill="none" stroke="${edgeAccent}" stroke-opacity="${cornerAlpha}" stroke-width="2.2"/>
            <rect x="11" y="11" width="4" height="4" fill="${edgeAccent}" fill-opacity="0.7"/>
            <rect x="265" y="11" width="4" height="4" fill="${edgeAccent}" fill-opacity="0.7"/>
            <rect x="11" y="125" width="4" height="4" fill="${edgeAccent}" fill-opacity="0.7"/>
            <rect x="265" y="125" width="4" height="4" fill="${edgeAccent}" fill-opacity="0.7"/>
          </svg>`
        )
      : svgDataUri(
          `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 280 140" preserveAspectRatio="none">
            <rect x="2" y="2" width="276" height="136" rx="5" fill="${fillColor}" stroke="${stroke}" stroke-width="2"/>
            <rect x="7" y="7" width="266" height="126" rx="3" fill="none" stroke="${edgeAccent}" stroke-opacity="${innerAlpha}" stroke-width="1"/>
            <path d="M2 16L16 2M264 2L278 16M2 124L16 138M264 138L278 124" stroke="${edgeAccent}" stroke-opacity="${cornerAlpha}" stroke-width="1.75"/>
            <circle cx="13" cy="13" r="2" fill="${edgeAccent}" fill-opacity="0.75"/>
            <circle cx="267" cy="13" r="2" fill="${edgeAccent}" fill-opacity="0.75"/>
            <circle cx="13" cy="127" r="2" fill="${edgeAccent}" fill-opacity="0.75"/>
            <circle cx="267" cy="127" r="2" fill="${edgeAccent}" fill-opacity="0.75"/>
          </svg>`
        );
  };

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

  return {
    'node-body:default': makeNodeBody(tokens.nodeSystem),
    'node-body:vision': makeNodeBody(tokens.nodeSystem),
    'node-body:goal': makeNodeBody(tokens.nodeSubsystem),
    'node-body:agent_task': makeNodeBody(tokens.nodeCapability),
    'node-body:human_task': makeNodeBody(tokens.nodeAnnotation),
    'node-body:system': makeNodeBody(tokens.nodeSystem),
    'node-body:subsystem': makeNodeBody(tokens.nodeSubsystem),
    'node-body:capability': makeNodeBody(tokens.nodeCapability),
    'node-body:capability_aspect': makeNodeBody(tokens.nodeCapability),
    'node-body:sub_workflow': makeNodeBody(tokens.nodeCapability),
    'node-body:branching': makeNodeBody(tokens.nodeBranching),
    'node-body:multi_in_single_out': makeNodeBody(tokens.nodeBranching),
    'node-body:single_in_multi_out': makeNodeBody(tokens.nodeBranching),
    'node-body:fan_out': makeNodeBody(tokens.nodeBranching),
    'node-body:object_variable': makeNodeBody(tokens.nodeObject),
    'node-body:field_break': makeNodeBody(tokens.nodeObject),
    'node-body:eval_node': makeNodeBody(tokens.nodeEval),
    'node-body:attached_capability': makeNodeBody(tokens.nodeCapability),
    'node-body:script_node': makeNodeBody(tokens.nodeScript),
    'node-body:task_checklist': makeNodeBody(tokens.nodeCapability),
    'ui:tile': tileFrame,
    'ui:button': buttonFrame,
    'ui:panel': panelFrame,
    'ui:section': sectionFrame,
    'ui:topbar': topbarFrame,
    'ui:toolbar': toolbarFrame,
  };
}

function hslToHex(h: number, s: number, l: number): string {
  const hue = ((h % 360) + 360) % 360;
  const sat = Math.max(0, Math.min(100, s)) / 100;
  const lig = Math.max(0, Math.min(100, l)) / 100;
  const a = sat * Math.min(lig, 1 - lig);
  const f = (n: number) => {
    const k = (n + hue / 30) % 12;
    const color = lig - a * Math.max(Math.min(k - 3, 9 - k, 1), -1);
    return Math.round(255 * color).toString(16).padStart(2, '0');
  };
  return `#${f(0)}${f(8)}${f(4)}`.toUpperCase();
}

export function deriveThemeTokensFromId(id: string, mode: ATAXThemeMode): ATAXThemeTokens {
  const seed = hashThemeId(id);
  const hue = seed % 360;
  const hue2 = (hue + 38) % 360;
  const hue3 = (hue + 210) % 360;
  const fontPack = selectFontPackForTheme(id);

  if (mode === 'light') {
    return {
      canvas: hslToHex(hue, 20, 94),
      canvasPanel: hslToHex(hue, 22, 97),
      canvasPanelStrong: hslToHex(hue, 18, 89),
      grid: `hsla(${hue}, 24%, 25%, 0.11)`,
      text: hslToHex(hue, 24, 15),
      textMuted: hslToHex(hue, 14, 41),
      nodeText: hslToHex(hue, 26, 14),
      nodeMuted: hslToHex(hue, 14, 39),
      nodeBorder: hslToHex(hue, 18, 66),
      nodeBorderSelected: hslToHex(hue, 65, 38),
      edge: hslToHex(hue, 58, 40),
      edgeSelected: hslToHex(hue, 72, 46),
      handle: hslToHex(hue, 62, 42),
      handleBorder: hslToHex(hue, 20, 94),
      accent: hslToHex(hue, 68, 42),
      accentSoft: `hsla(${hue}, 68%, 42%, 0.16)`,
      nodeSystem: hslToHex(hue, 22, 87),
      nodeSubsystem: hslToHex(hue2, 20, 86),
      nodeBranching: hslToHex(hue3, 20, 87),
      nodeObject: hslToHex((hue + 145) % 360, 20, 86),
      nodeEval: hslToHex((hue + 275) % 360, 20, 87),
      nodeCapability: hslToHex(hue, 24, 88),
      nodeScript: hslToHex((hue + 160) % 360, 18, 85),
      nodeAnnotation: hslToHex(hue2, 22, 88),
      shadow: '0 6px 20px rgba(24, 24, 28, 0.16)',
      radius: '3px',
      fontDisplay: fontPack.display,
      fontBody: fontPack.body,
      fontMono: fontPack.mono,
    };
  }

  return {
    canvas: hslToHex(hue, 22, 7),
    canvasPanel: hslToHex(hue, 20, 10),
    canvasPanelStrong: hslToHex(hue, 18, 14),
    grid: `hsla(${hue}, 40%, 70%, 0.10)`,
    text: hslToHex(hue, 18, 90),
    textMuted: hslToHex(hue, 12, 62),
    nodeText: hslToHex(hue, 20, 93),
    nodeMuted: hslToHex(hue, 14, 68),
    nodeBorder: hslToHex(hue, 22, 34),
    nodeBorderSelected: hslToHex(hue, 72, 62),
    edge: hslToHex(hue, 56, 48),
    edgeSelected: hslToHex(hue, 76, 65),
    handle: hslToHex(hue, 66, 54),
    handleBorder: hslToHex(hue, 22, 12),
    accent: hslToHex(hue, 68, 54),
    accentSoft: `hsla(${hue}, 68%, 54%, 0.20)`,
    nodeSystem: hslToHex(hue, 26, 15),
    nodeSubsystem: hslToHex(hue2, 24, 15),
    nodeBranching: hslToHex(hue3, 24, 16),
    nodeObject: hslToHex((hue + 145) % 360, 24, 15),
    nodeEval: hslToHex((hue + 275) % 360, 24, 16),
    nodeCapability: hslToHex(hue, 24, 16),
    nodeScript: hslToHex((hue + 160) % 360, 22, 13),
    nodeAnnotation: hslToHex(hue2, 22, 16),
    shadow: '0 8px 24px rgba(0, 0, 0, 0.48)',
    radius: '3px',
    fontDisplay: fontPack.display,
    fontBody: fontPack.body,
    fontMono: fontPack.mono,
  };
}

export const ATAX_THEMES: Record<ATAXThemeId, ATAXThemeDefinition> = {
  aurelkeep: {
    id: 'aurelkeep',
    mode: 'dark',
    fontPack: ATAX_FONT_PACKS.aurelkeep,
    label: 'AURELKEEP',
    description: 'Dark fortress stone, parchment, iron and restrained ember-gold',
    spriteIcons: {
      vision: 'vision-beacon', goal: 'goal-flag', task: 'agent-bot', agent_task: 'agent-bot',
      human_task: 'human-engineer', system: 'system-core', subsystem: 'gear-engine', capability: 'magic-orb',
      capability_aspect: 'gear-engine', sub_workflow: 'starship-craft', object_variable: 'star-coin',
      field_break: 'gear-engine', eval_node: 'eval-shield', attached_capability: 'magic-orb', script_node: 'flame-forge',
      task_checklist: 'goal-flag', multi_in_single_out: 'cyber-crawler', single_in_multi_out: 'wing-drone',
      fan_out: 'starship-craft', worksocket_task: 'explorer-bot', worksocket_agent_task: 'agent-bot',
      worksocket_human_task: 'human-engineer', worksocket_coord_task: 'wing-drone', worksocket_worker: 'cyber-crawler',
      capability_tile: 'magic-orb',
    },
    tokens: {
      canvas: '#120F0D',
      canvasPanel: '#1A1511',
      canvasPanelStrong: '#241C16',
      grid: 'rgba(173, 143, 103, 0.10)',
      text: '#E9E0D2',
      textMuted: '#A99C8A',
      nodeText: '#F1E7D5',
      nodeMuted: '#B9AB97',
      nodeBorder: '#6B5944',
      nodeBorderSelected: '#D2A85A',
      edge: '#A47B3B',
      edgeSelected: '#E4C27A',
      handle: '#C79A4B',
      handleBorder: '#2A211A',
      accent: '#C79A4B',
      accentSoft: 'rgba(199, 154, 75, 0.20)',
      nodeSystem: '#30261D',
      nodeSubsystem: '#29221D',
      nodeBranching: '#33291F',
      nodeObject: '#27221C',
      nodeEval: '#2C2431',
      nodeCapability: '#2B241D',
      nodeScript: '#211E19',
      nodeAnnotation: '#332A20',
      shadow: '0 8px 24px rgba(0, 0, 0, 0.48)',
      radius: '3px',
      fontDisplay: ATAX_FONT_PACKS.aurelkeep.display,
      fontBody: ATAX_FONT_PACKS.aurelkeep.body,
      fontMono: ATAX_FONT_PACKS.aurelkeep.mono,
    },
  },
  hexcraft: {
    id: 'hexcraft',
    mode: 'dark',
    fontPack: ATAX_FONT_PACKS.hexcraft,
    label: 'HEXCRAFT',
    description: 'Bone, ember and elemental charcoal inspired by the Hexcraft icon set',
    spriteIcons: {
      vision: 'magic-orb', goal: 'star-coin', task: 'cyber-crawler', agent_task: 'cyber-crawler',
      human_task: 'human-engineer', system: 'gear-engine', subsystem: 'flame-forge', capability: 'magic-orb',
      capability_aspect: 'eval-shield', sub_workflow: 'starship-craft', object_variable: 'star-coin',
      field_break: 'flame-forge', eval_node: 'eval-shield', attached_capability: 'magic-orb', script_node: 'flame-forge',
      task_checklist: 'goal-flag', multi_in_single_out: 'wing-drone', single_in_multi_out: 'cyber-crawler',
      fan_out: 'starship-craft', worksocket_task: 'explorer-bot', worksocket_agent_task: 'cyber-crawler',
      worksocket_human_task: 'human-engineer', worksocket_coord_task: 'wing-drone', worksocket_worker: 'gear-engine',
      capability_tile: 'magic-orb',
    },
    tokens: {
      canvas: '#11100E',
      canvasPanel: '#191714',
      canvasPanelStrong: '#252019',
      grid: 'rgba(202, 174, 125, 0.09)',
      text: '#E8DFC9',
      textMuted: '#9F9582',
      nodeText: '#F2E8D0',
      nodeMuted: '#B4A98F',
      nodeBorder: '#625645',
      nodeBorderSelected: '#D7A75A',
      edge: '#B56E3C',
      edgeSelected: '#E6B66D',
      handle: '#D08A4C',
      handleBorder: '#282119',
      accent: '#D08A4C',
      accentSoft: 'rgba(208, 138, 76, 0.18)',
      nodeSystem: '#2D2820',
      nodeSubsystem: '#26231E',
      nodeBranching: '#32271F',
      nodeObject: '#27231D',
      nodeEval: '#292329',
      nodeCapability: '#2B261F',
      nodeScript: '#201E1A',
      nodeAnnotation: '#30281F',
      shadow: '0 7px 22px rgba(0, 0, 0, 0.46)',
      radius: '2px',
      fontDisplay: ATAX_FONT_PACKS.hexcraft.display,
      fontBody: ATAX_FONT_PACKS.hexcraft.body,
      fontMono: ATAX_FONT_PACKS.hexcraft.mono,
    },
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
  modes: ATAXThemeMode[];
  assets: Array<{ mode: ATAXThemeMode; kind: 'node-body' | 'icon' | 'ui' | 'font'; role: string; url: string }>;
}): ATAXThemeDefinition {
  const bundled = ATAX_THEMES[pack.id];
  const modeAssets: Record<ATAXThemeMode, Record<string, string>> = {
    light: {},
    dark: {},
  };
  for (const asset of pack.assets) {
    modeAssets[asset.mode][`${asset.kind}:${asset.role}`] = asset.url;
  }
  const preferredMode: ATAXThemeMode = pack.modes.includes('dark') ? 'dark' : 'light';
  const activeAssets =
    Object.keys(modeAssets[preferredMode]).length > 0
      ? modeAssets[preferredMode]
      : modeAssets[preferredMode === 'dark' ? 'light' : 'dark'];

  if (bundled) {
    return {
      ...bundled,
      id: pack.id,
      label: pack.label,
      mode: preferredMode,
      modeAssets,
      assetUrls: activeAssets,
    };
  }

  return {
    id: pack.id,
    label: pack.label,
    description: `Supabase theme pack: ${pack.label}`,
    mode: preferredMode,
    fontPack: selectFontPackForTheme(pack.id),
    isDerived: true,
    spriteIcons: DEFAULT_NODE_SPRITE_ICONS,
    tokens: deriveThemeTokensFromId(pack.id, preferredMode),
    modeAssets,
    assetUrls: activeAssets,
  };
}

function applyMode(theme: ATAXThemeDefinition, mode: ATAXThemeMode): ATAXThemeDefinition {
  const modeSpecificAssets = theme.modeAssets?.[mode];
  const fallbackAssets = theme.modeAssets?.[mode === 'dark' ? 'light' : 'dark'];
  const remoteAssets =
    modeSpecificAssets && Object.keys(modeSpecificAssets).length > 0
      ? modeSpecificAssets
      : fallbackAssets && Object.keys(fallbackAssets).length > 0
        ? fallbackAssets
        : theme.assetUrls || {};

  const nextTokens: ATAXThemeTokens = theme.isDerived
    ? deriveThemeTokensFromId(theme.id, mode)
    : mode === 'dark'
      ? theme.tokens
      : {
          ...theme.tokens,
          canvas: '#F4F0E8',
          canvasPanel: '#FBF8F1',
          canvasPanelStrong: '#E9E1D4',
          grid: 'rgba(76, 62, 47, 0.10)',
          text: '#2C2822',
          textMuted: '#756B5D',
          nodeText: '#28231D',
          nodeMuted: '#71675A',
          nodeBorder: '#B9AA96',
          nodeBorderSelected: '#8B6431',
          edge: '#9A6A32',
          edgeSelected: '#B57A36',
          handle: '#A56F2D',
          handleBorder: '#F4F0E8',
          accent: '#A56F2D',
          accentSoft: 'rgba(165, 111, 45, 0.16)',
          nodeSystem: '#E8E0D4',
          nodeSubsystem: '#E5DDD1',
          nodeBranching: '#EAE0D2',
          nodeObject: '#E6DED2',
          nodeEval: '#E4DCE8',
          nodeCapability: '#E8E0D4',
          nodeScript: '#DED9D0',
          nodeAnnotation: '#E9DFD2',
          shadow: '0 5px 18px rgba(45, 35, 25, 0.18)',
        };

  const bundledAssets = buildBundledBodyAssets(theme.id, nextTokens, mode);
  return {
    ...theme,
    mode,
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
          modes: ATAXThemeMode[];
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
  const theme = useMemo(() => applyMode(selectedBase, mode), [selectedBase, mode]);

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
      '--atax-theme-minimap-mask': mode === 'light' ? 'rgba(244, 240, 232, 0.72)' : 'rgba(18, 12, 10, 0.72)',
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
