import React, { createContext, useContext, useEffect, useMemo, useState } from 'react';
import type { SpriteIconPackId, SpriteRoleKey } from '../utils/spriteIcons';

export type ATAXThemeId = 'aurelkeep' | 'hexcraft';

export interface ATAXThemeDefinition {
  id: ATAXThemeId;
  label: string;
  description: string;
  spriteIcons: Partial<Record<SpriteRoleKey, SpriteIconPackId>>;
  tokens: {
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
  };
}

export const ATAX_THEMES: Record<ATAXThemeId, ATAXThemeDefinition> = {
  aurelkeep: {
    id: 'aurelkeep',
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
      fontDisplay: "'Avenir Next', 'Cinzel', Georgia, serif",
      fontBody: "'Segoe UI', system-ui, sans-serif",
      fontMono: "'JetBrains Mono', ui-monospace, monospace",
    },
  },
  hexcraft: {
    id: 'hexcraft',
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
      fontDisplay: "'Avenir Next', Georgia, serif",
      fontBody: "'Segoe UI', system-ui, sans-serif",
      fontMono: "'JetBrains Mono', ui-monospace, monospace",
    },
  },
};

interface ATAXThemeContextValue {
  themeId: ATAXThemeId;
  theme: ATAXThemeDefinition;
  setThemeId: (themeId: ATAXThemeId) => void;
}

const ATAXThemeContext = createContext<ATAXThemeContextValue | null>(null);

const STORAGE_KEY = 'atax.ui.theme';

function readStoredTheme(): ATAXThemeId {
  if (typeof window === 'undefined') return 'aurelkeep';
  const value = window.localStorage.getItem(STORAGE_KEY);
  return value === 'hexcraft' || value === 'aurelkeep' ? value : 'aurelkeep';
}

export function ATAXThemeProvider({ children }: { children: React.ReactNode }) {
  const [themeId, setThemeIdState] = useState<ATAXThemeId>(readStoredTheme);
  const theme = ATAX_THEMES[themeId];

  const setThemeId = (next: ATAXThemeId) => {
    setThemeIdState(next);
    window.localStorage.setItem(STORAGE_KEY, next);
  };

  useEffect(() => {
    const root = document.documentElement;
    root.dataset.ataxTheme = themeId;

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
      '--atax-theme-font-display': theme.tokens.fontDisplay,
      '--atax-theme-font-body': theme.tokens.fontBody,
      '--atax-theme-font-mono': theme.tokens.fontMono,
    };

    for (const [name, value] of Object.entries(entries)) {
      root.style.setProperty(name, value);
    }
  }, [theme, themeId]);

  const value = useMemo(() => ({ themeId, theme, setThemeId }), [theme, themeId]);

  return <ATAXThemeContext.Provider value={value}>{children}</ATAXThemeContext.Provider>;
}

export function useATAXTheme(): ATAXThemeContextValue {
  const context = useContext(ATAXThemeContext);
  if (!context) throw new Error('useATAXTheme must be used inside ATAXThemeProvider');
  return context;
}
