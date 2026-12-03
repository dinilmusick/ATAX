import React, { createContext, useContext, useEffect, useMemo, useState } from 'react';
import type { SpriteIconPackId, SpriteRoleKey } from '../utils/spriteIcons';

export type ATAXThemeId = string;
export type ATAXThemeMode = 'light' | 'dark';

export interface ATAXThemeDefinition {
  mode: ATAXThemeMode;
  assetUrls?: Record<string, string>;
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
    mode: 'dark',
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
    mode: 'dark',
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
  assets: Array<{ mode: ATAXThemeMode; kind: 'node-body' | 'icon' | 'ui'; role: string; url: string }>;
}): ATAXThemeDefinition {
  const base = ATAX_THEMES[pack.id] || ATAX_THEMES.hexcraft;
  const assetUrls: Record<string, string> = {};
  for (const asset of pack.assets) {
    assetUrls[`${asset.kind}:${asset.role}`] = asset.url;
  }
  return {
    ...base,
    id: pack.id,
    label: pack.label,
    description: `Supabase theme pack: ${pack.label}`,
    mode: pack.modes.includes('dark') ? 'dark' : 'light',
    assetUrls,
  };
}

function applyMode(theme: ATAXThemeDefinition, mode: ATAXThemeMode): ATAXThemeDefinition {
  if (mode === 'dark') return { ...theme, mode: 'dark' };
  return {
    ...theme,
    mode: 'light',
    tokens: {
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
    },
  };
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
          assets: Array<{ mode: ATAXThemeMode; kind: 'node-body' | 'icon' | 'ui'; role: string; url: string }>;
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

    for (const [key, value] of Object.entries(entries)) root.style.setProperty(key, value);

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
