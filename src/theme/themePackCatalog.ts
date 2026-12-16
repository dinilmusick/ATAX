import {
  enforceThemeTokensRules,
  hslToHex,
  type ThemeColorMode,
} from './themeColors.ts';

export type CanonicalThemeMode = ThemeColorMode;

export interface CanonicalFontPack {
  id: string;
  label: string;
  display: string;
  body: string;
  mono: string;
  googleFontsUrl: string;
}

export interface CanonicalThemeTokens {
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

export interface ThemePackModeCompleteness {
  complete: boolean;
  requiredCount: number;
  presentCount: number;
  missingRoles: string[];
}

export interface ThemePackCompleteness {
  complete: boolean;
  modes: Record<CanonicalThemeMode, ThemePackModeCompleteness>;
}

export interface CuratedThemePackDefinition {
  id: string;
  label: string;
  description: string;
  fontPack: CanonicalFontPack;
  tokens: Record<CanonicalThemeMode, CanonicalThemeTokens>;
}

export const CANONICAL_FONT_PACKS: Record<string, CanonicalFontPack> = {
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
  'verdant-grove': {
    id: 'verdant-grove',
    label: 'Botanical Editorial',
    display: "'Fraunces', Georgia, serif",
    body: "'Inter', 'Segoe UI', system-ui, sans-serif",
    mono: "'JetBrains Mono', ui-monospace, monospace",
    googleFontsUrl:
      'https://fonts.googleapis.com/css2?family=Fraunces:wght@600;700&family=Inter:wght@400;500;600;700&family=JetBrains+Mono:wght@400;500;600;700&display=swap',
  },
  'nordic-fjord': {
    id: 'nordic-fjord',
    label: 'Nordic Architectural',
    display: "'Space Grotesk', system-ui, sans-serif",
    body: "'IBM Plex Sans', 'Segoe UI', system-ui, sans-serif",
    mono: "'Fira Code', ui-monospace, monospace",
    googleFontsUrl:
      'https://fonts.googleapis.com/css2?family=Space+Grotesk:wght@600;700&family=IBM+Plex+Sans:wght@400;500;600;700&family=Fira+Code:wght@400;500;600;700&display=swap',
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

export function hashCanonicalThemeId(id: string): number {
  let h = 2166136261;
  for (let i = 0; i < id.length; i += 1) {
    h ^= id.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return Math.abs(h);
}

export function selectCanonicalFontPack(id: string): CanonicalFontPack {
  if (CANONICAL_FONT_PACKS[id]) return CANONICAL_FONT_PACKS[id];
  const key = DERIVED_FONT_PACK_KEYS[hashCanonicalThemeId(id) % DERIVED_FONT_PACK_KEYS.length];
  return CANONICAL_FONT_PACKS[key];
}

export function deriveCanonicalThemeTokens(
  id: string,
  mode: CanonicalThemeMode
): CanonicalThemeTokens {
  const seed = hashCanonicalThemeId(id);
  const hue = seed % 360;
  const hue2 = (hue + 38) % 360;
  const hue3 = (hue + 210) % 360;
  const fontPack = selectCanonicalFontPack(id);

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

const DEFAULT_BUNDLED_LIGHT_OVERRIDES = {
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

const AURELKEEP_DARK = enforceThemeTokensRules(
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
    fontDisplay: CANONICAL_FONT_PACKS.aurelkeep.display,
    fontBody: CANONICAL_FONT_PACKS.aurelkeep.body,
    fontMono: CANONICAL_FONT_PACKS.aurelkeep.mono,
  },
  'dark'
);

const HEXCRAFT_DARK = enforceThemeTokensRules(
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
    fontDisplay: CANONICAL_FONT_PACKS.hexcraft.display,
    fontBody: CANONICAL_FONT_PACKS.hexcraft.body,
    fontMono: CANONICAL_FONT_PACKS.hexcraft.mono,
  },
  'dark'
);

const VERDANT_GROVE_DARK = enforceThemeTokensRules(
  {
    canvas: '#111815',
    canvasPanel: '#18221D',
    canvasPanelStrong: '#202D27',
    grid: 'rgba(143, 184, 158, 0.10)',
    text: '#E6DCE3',
    textMuted: '#B3A4AE',
    nodeText: '#E8DFE5',
    nodeMuted: '#B8AAB3',
    nodeBorder: '#4E6256',
    nodeBorderSelected: '#8FB89E',
    edge: '#7EA48C',
    edgeSelected: '#9CC2AA',
    handle: '#8FB89E',
    handleBorder: '#18221D',
    accent: '#8FB89E',
    accentSoft: 'rgba(143, 184, 158, 0.18)',
    nodeSystem: '#1E2B24',
    nodeSubsystem: '#1A2620',
    nodeBranching: '#212E27',
    nodeObject: '#1B2721',
    nodeEval: '#23272A',
    nodeCapability: '#1E2A22',
    nodeScript: '#121A16',
    nodeAnnotation: '#222D26',
    shadow: '0 8px 24px rgba(0, 0, 0, 0.44)',
    radius: '6px',
    fontDisplay: CANONICAL_FONT_PACKS['verdant-grove'].display,
    fontBody: CANONICAL_FONT_PACKS['verdant-grove'].body,
    fontMono: CANONICAL_FONT_PACKS['verdant-grove'].mono,
  },
  'dark'
);

const VERDANT_GROVE_LIGHT = enforceThemeTokensRules(
  {
    canvas: '#EFF3EF',
    canvasPanel: '#F6F9F5',
    canvasPanelStrong: '#E5ECE6',
    grid: 'rgba(77, 120, 96, 0.10)',
    text: '#2B1E27',
    textMuted: '#63515E',
    nodeText: '#2B1E27',
    nodeMuted: '#63515E',
    nodeBorder: '#9FB0A5',
    nodeBorderSelected: '#4D7860',
    edge: '#5A836B',
    edgeSelected: '#4D7860',
    handle: '#4D7860',
    handleBorder: '#EFF3EF',
    accent: '#4D7860',
    accentSoft: 'rgba(77, 120, 96, 0.15)',
    nodeSystem: '#EBF1EC',
    nodeSubsystem: '#F0F5F0',
    nodeBranching: '#E7EFE8',
    nodeObject: '#ECF2ED',
    nodeEval: '#ECEAF0',
    nodeCapability: '#EEF4EF',
    nodeScript: '#E8EFE9',
    nodeAnnotation: '#EDF3EE',
    shadow: '0 6px 20px rgba(24, 34, 28, 0.12)',
    radius: '6px',
    fontDisplay: CANONICAL_FONT_PACKS['verdant-grove'].display,
    fontBody: CANONICAL_FONT_PACKS['verdant-grove'].body,
    fontMono: CANONICAL_FONT_PACKS['verdant-grove'].mono,
  },
  'light'
);

const NORDIC_FJORD_DARK = enforceThemeTokensRules(
  {
    canvas: '#0F161E',
    canvasPanel: '#15202B',
    canvasPanelStrong: '#1D2B38',
    grid: 'rgba(127, 174, 196, 0.10)',
    text: '#EAE1D8',
    textMuted: '#B6A89B',
    nodeText: '#ECE4DC',
    nodeMuted: '#BCAE9F',
    nodeBorder: '#485E72',
    nodeBorderSelected: '#7FAEC4',
    edge: '#6E9CB3',
    edgeSelected: '#8EC0D6',
    handle: '#7FAEC4',
    handleBorder: '#15202B',
    accent: '#7FAEC4',
    accentSoft: 'rgba(127, 174, 196, 0.18)',
    nodeSystem: '#1B2836',
    nodeSubsystem: '#16222E',
    nodeBranching: '#1E2D3C',
    nodeObject: '#172430',
    nodeEval: '#202636',
    nodeCapability: '#182634',
    nodeScript: '#0F1720',
    nodeAnnotation: '#1C2A37',
    shadow: '0 8px 24px rgba(0, 0, 0, 0.46)',
    radius: '4px',
    fontDisplay: CANONICAL_FONT_PACKS['nordic-fjord'].display,
    fontBody: CANONICAL_FONT_PACKS['nordic-fjord'].body,
    fontMono: CANONICAL_FONT_PACKS['nordic-fjord'].mono,
  },
  'dark'
);

const NORDIC_FJORD_LIGHT = enforceThemeTokensRules(
  {
    canvas: '#EEF3F7',
    canvasPanel: '#F6F9FB',
    canvasPanelStrong: '#E3ECF2',
    grid: 'rgba(67, 113, 138, 0.10)',
    text: '#34271B',
    textMuted: '#6B5A4C',
    nodeText: '#34271B',
    nodeMuted: '#6B5A4C',
    nodeBorder: '#95AABA',
    nodeBorderSelected: '#43718A',
    edge: '#53819A',
    edgeSelected: '#43718A',
    handle: '#43718A',
    handleBorder: '#EEF3F7',
    accent: '#43718A',
    accentSoft: 'rgba(67, 113, 138, 0.15)',
    nodeSystem: '#E8F0F6',
    nodeSubsystem: '#EFF5F9',
    nodeBranching: '#E5EEF5',
    nodeObject: '#EAF1F7',
    nodeEval: '#ECEAF3',
    nodeCapability: '#ECF3F8',
    nodeScript: '#E6EFF5',
    nodeAnnotation: '#EBF2F7',
    shadow: '0 6px 20px rgba(20, 32, 44, 0.12)',
    radius: '4px',
    fontDisplay: CANONICAL_FONT_PACKS['nordic-fjord'].display,
    fontBody: CANONICAL_FONT_PACKS['nordic-fjord'].body,
    fontMono: CANONICAL_FONT_PACKS['nordic-fjord'].mono,
  },
  'light'
);

export const CURATED_THEME_PACKS: Record<string, CuratedThemePackDefinition> = {
  aurelkeep: {
    id: 'aurelkeep',
    label: 'AURELKEEP',
    description: 'Pastel fortress stone, muted cool slate ink and desaturated warm sand',
    fontPack: CANONICAL_FONT_PACKS.aurelkeep,
    tokens: {
      dark: AURELKEEP_DARK,
      light: enforceThemeTokensRules({ ...AURELKEEP_DARK, ...DEFAULT_BUNDLED_LIGHT_OVERRIDES }, 'light'),
    },
  },
  hexcraft: {
    id: 'hexcraft',
    label: 'HEXCRAFT',
    description: 'Pastel slate-charcoal, muted copper mist and complementary cool ink',
    fontPack: CANONICAL_FONT_PACKS.hexcraft,
    tokens: {
      dark: HEXCRAFT_DARK,
      light: enforceThemeTokensRules({ ...HEXCRAFT_DARK, ...DEFAULT_BUNDLED_LIGHT_OVERRIDES }, 'light'),
    },
  },
  'verdant-grove': {
    id: 'verdant-grove',
    label: 'Verdant Grove',
    description: 'Botanical obsidian & muted sage moss with Fraunces, Inter, JetBrains Mono and Lucide icons',
    fontPack: CANONICAL_FONT_PACKS['verdant-grove'],
    tokens: {
      dark: VERDANT_GROVE_DARK,
      light: VERDANT_GROVE_LIGHT,
    },
  },
  'nordic-fjord': {
    id: 'nordic-fjord',
    label: 'Nordic Fjord',
    description: 'Glacial slate & aurora mist with Space Grotesk, IBM Plex Sans, Fira Code and Tabler icons',
    fontPack: CANONICAL_FONT_PACKS['nordic-fjord'],
    tokens: {
      dark: NORDIC_FJORD_DARK,
      light: NORDIC_FJORD_LIGHT,
    },
  },
};

export function formatThemePackLabel(packId: string): string {
  return packId.replace(/[-_]+/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
}

export function resolveCanonicalThemePackMetadata(
  packId: string,
  assets: Array<{ mode: CanonicalThemeMode; kind: string; role: string; url: string }>,
  requiredRoles: Record<string, readonly string[]>
): {
  description: string;
  fontPack: CanonicalFontPack;
  tokens: Record<CanonicalThemeMode, CanonicalThemeTokens>;
  modeAssets: Record<CanonicalThemeMode, Record<string, string>>;
  assetUrls: Record<string, string>;
  completeness: ThemePackCompleteness;
} {
  const curated = CURATED_THEME_PACKS[packId];
  const fontPack = curated ? curated.fontPack : selectCanonicalFontPack(packId);
  const tokens: Record<CanonicalThemeMode, CanonicalThemeTokens> = curated
    ? curated.tokens
    : {
        dark: deriveCanonicalThemeTokens(packId, 'dark'),
        light: deriveCanonicalThemeTokens(packId, 'light'),
      };
  const description = curated
    ? curated.description
    : `Supabase theme pack: ${formatThemePackLabel(packId)}`;

  const modeAssets: Record<CanonicalThemeMode, Record<string, string>> = {
    dark: {},
    light: {},
  };
  for (const asset of assets) {
    if (asset.mode === 'dark' || asset.mode === 'light') {
      modeAssets[asset.mode][`${asset.kind}:${asset.role}`] = asset.url;
    }
  }
  const assetUrls =
    Object.keys(modeAssets.dark).length > 0 ? { ...modeAssets.dark } : { ...modeAssets.light };

  const requiredKeys: string[] = [];
  for (const [kind, roles] of Object.entries(requiredRoles)) {
    for (const role of roles) {
      requiredKeys.push(`${kind}:${role}`);
    }
  }

  const modeCompleteness = (mode: CanonicalThemeMode): ThemePackModeCompleteness => {
    const present = modeAssets[mode];
    const missingRoles = requiredKeys.filter((key) => !present[key]);
    return {
      complete: missingRoles.length === 0,
      requiredCount: requiredKeys.length,
      presentCount: requiredKeys.length - missingRoles.length,
      missingRoles,
    };
  };

  const darkCompleteness = modeCompleteness('dark');
  const lightCompleteness = modeCompleteness('light');

  return {
    description,
    fontPack,
    tokens,
    modeAssets,
    assetUrls,
    completeness: {
      complete: darkCompleteness.complete && lightCompleteness.complete,
      modes: {
        dark: darkCompleteness,
        light: lightCompleteness,
      },
    },
  };
}
