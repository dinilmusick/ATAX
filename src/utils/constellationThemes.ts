export type ConstellationSkinId = 'cosmic' | 'forest' | 'aurora' | 'ember';
export type ConstellationNodeShape = 'star-badge' | 'leaf' | 'crystal' | 'hex-rune';
export type ConstellationConnectorStyle = 'starlight' | 'twig' | 'aurora-ray' | 'copper-wire';

export interface ConstellationTonePalette {
  stroke: string;
  glow: string;
  nodeFill: string;
  nodeBorder: string;
  nodeIcon: string;
  labelText: string;
  headerText: string;
  subtitleText: string;
  addBg: string;
  addBorder: string;
  addText: string;
  cardBg: string;
  cardBorder: string;
}

export interface ConstellationThemeSkin {
  skinId: ConstellationSkinId;
  themeId: string;
  label: string;
  shortLabel: string;
  description: string;
  nodeShape: ConstellationNodeShape;
  connectorStyle: ConstellationConnectorStyle;
  backdropFallbackCss: string;
  frameBorder: string;
  ambientStarColor: string;
  primary: ConstellationTonePalette;
  secondary: ConstellationTonePalette;
  accent: ConstellationTonePalette;
  leafColors: {
    maple: { fill: string; stroke: string; vein: string };
    oak: { fill: string; stroke: string; vein: string };
    ginkgo: { fill: string; stroke: string; vein: string };
    birch: { fill: string; stroke: string; vein: string };
  };
}

export const CONSTELLATION_THEME_OPTIONS: ReadonlyArray<{
  themeId: string;
  skinId: ConstellationSkinId;
  label: string;
  description: string;
}> = [
  {
    themeId: 'aurelkeep',
    skinId: 'cosmic',
    label: 'Cosmic Starfield',
    description: 'Deep space nebula sky with glowing neural constellations and star badges',
  },
  {
    themeId: 'verdant-grove',
    skinId: 'forest',
    label: 'Forest Floor',
    description: 'Autumn mossy ground where every group forms a drift of fallen leaves',
  },
  {
    themeId: 'nordic-fjord',
    skinId: 'aurora',
    label: 'Arctic Aurora',
    description: 'Polar aurora veil with faceted crystalline star nodes',
  },
  {
    themeId: 'hexcraft',
    skinId: 'ember',
    label: 'Obsidian Ember',
    description: 'Twilight copper nebula with hexagonal etched runestones',
  },
];

export function resolveConstellationSkinId(themeId: string): ConstellationSkinId {
  const key = (themeId || '').toLowerCase().trim();
  if (key === 'verdant-grove' || key.includes('forest') || key.includes('grove') || key.includes('leaf') || key.includes('botanical')) {
    return 'forest';
  }
  if (key === 'nordic-fjord' || key.includes('aurora') || key.includes('arctic') || key.includes('frost') || key.includes('ice')) {
    return 'aurora';
  }
  if (key === 'hexcraft' || key.includes('ember') || key.includes('copper') || key.includes('foundry') || key.includes('volcan')) {
    return 'ember';
  }
  return 'cosmic';
}

export function resolveConstellationThemeSkin(
  themeId: string,
  mode: 'dark' | 'light' = 'dark',
): ConstellationThemeSkin {
  const skinId = resolveConstellationSkinId(themeId);
  const isLight = mode === 'light';

  if (skinId === 'forest') {
    return {
      skinId: 'forest',
      themeId,
      label: 'Forest Floor',
      shortLabel: 'Forest',
      description: 'Mossy forest floor with fallen maple, oak, ginkgo, and birch leaves',
      nodeShape: 'leaf',
      connectorStyle: 'twig',
      backdropFallbackCss: isLight
        ? 'radial-gradient(ellipse 80% 60% at 25% 25%, #dbe3d4 0%, #c6d0ba 55%, #b3bfa6 100%)'
        : 'radial-gradient(ellipse 75% 65% at 25% 30%, #243022 0%, #171f17 55%, #0e130e 100%)',
      frameBorder: isLight ? 'rgba(72, 92, 62, 0.35)' : 'rgba(138, 168, 114, 0.30)',
      ambientStarColor: isLight ? '#5a6b48' : '#d8c78a',
      primary: {
        stroke: isLight ? '#8a5a32' : '#c88b4b',
        glow: 'rgba(224, 134, 62, 0.38)',
        nodeFill: isLight ? '#7c3f1d' : '#2a2016',
        nodeBorder: isLight ? '#9c562c' : '#e0863e',
        nodeIcon: isLight ? '#fff7eb' : '#ffd8a8',
        labelText: isLight ? '#231e16' : '#f4ece0',
        headerText: isLight ? '#2d3b24' : '#e8d7b5',
        subtitleText: isLight ? '#546148' : '#b4be9e',
        addBg: isLight ? 'rgba(244, 240, 226, 0.72)' : 'rgba(24, 30, 20, 0.72)',
        addBorder: isLight ? 'rgba(124, 63, 29, 0.55)' : 'rgba(218, 146, 78, 0.55)',
        addText: isLight ? '#7c3f1d' : '#e6a863',
        cardBg: isLight ? 'rgba(246, 242, 232, 0.94)' : 'rgba(20, 24, 17, 0.90)',
        cardBorder: isLight ? 'rgba(124, 63, 29, 0.45)' : 'rgba(218, 146, 78, 0.50)',
      },
      secondary: {
        stroke: isLight ? '#6e7e46' : '#a8b865',
        glow: 'rgba(196, 186, 86, 0.32)',
        nodeFill: isLight ? '#4f6230' : '#242916',
        nodeBorder: isLight ? '#63783b' : '#c6b654',
        nodeIcon: isLight ? '#f7fae8' : '#efe7a4',
        labelText: isLight ? '#232818' : '#eef0dd',
        headerText: isLight ? '#3d4f22' : '#ded68e',
        subtitleText: isLight ? '#5b6647' : '#aeb58d',
        addBg: isLight ? 'rgba(240, 244, 228, 0.72)' : 'rgba(22, 26, 16, 0.72)',
        addBorder: isLight ? 'rgba(79, 98, 48, 0.55)' : 'rgba(198, 182, 84, 0.55)',
        addText: isLight ? '#4f6230' : '#ded68e',
        cardBg: isLight ? 'rgba(246, 245, 234, 0.94)' : 'rgba(19, 23, 15, 0.90)',
        cardBorder: isLight ? 'rgba(79, 98, 48, 0.45)' : 'rgba(198, 182, 84, 0.50)',
      },
      accent: {
        stroke: isLight ? '#8a4a3c' : '#c76850',
        glow: 'rgba(204, 96, 72, 0.35)',
        nodeFill: isLight ? '#7a3529' : '#2b1b16',
        nodeBorder: isLight ? '#964334' : '#d67258',
        nodeIcon: isLight ? '#fff2ee' : '#ffd2c4',
        labelText: isLight ? '#2b1c18' : '#f4e8e3',
        headerText: isLight ? '#6f2e22' : '#e89d86',
        subtitleText: isLight ? '#75534c' : '#bfa097',
        addBg: isLight ? 'rgba(246, 238, 234, 0.72)' : 'rgba(28, 20, 17, 0.72)',
        addBorder: isLight ? 'rgba(122, 53, 41, 0.55)' : 'rgba(214, 114, 88, 0.55)',
        addText: isLight ? '#7a3529' : '#e89d86',
        cardBg: isLight ? 'rgba(247, 241, 237, 0.94)' : 'rgba(24, 18, 15, 0.90)',
        cardBorder: isLight ? 'rgba(122, 53, 41, 0.45)' : 'rgba(214, 114, 88, 0.50)',
      },
      leafColors: {
        maple: { fill: '#9f4024', stroke: '#e0864b', vein: '#f4c798' },
        oak: { fill: '#7f5425', stroke: '#d49d56', vein: '#f0cfa0' },
        ginkgo: { fill: '#8f7722', stroke: '#dfd062', vein: '#faf0b2' },
        birch: { fill: '#5d6b30', stroke: '#a8bd68', vein: '#dce8b4' },
      },
    };
  }

  if (skinId === 'aurora') {
    return {
      skinId: 'aurora',
      themeId,
      label: 'Arctic Aurora',
      shortLabel: 'Aurora',
      description: 'Polar aurora veil with faceted crystalline star nodes',
      nodeShape: 'crystal',
      connectorStyle: 'aurora-ray',
      backdropFallbackCss: isLight
        ? 'radial-gradient(ellipse 80% 60% at 30% 20%, #e4f1f6 0%, #cfe2ea 55%, #bed4de 100%)'
        : 'radial-gradient(ellipse 75% 58% at 55% 15%, #163645 0%, #0b1926 52%, #060d16 100%)',
      frameBorder: isLight ? 'rgba(54, 112, 134, 0.32)' : 'rgba(103, 232, 249, 0.28)',
      ambientStarColor: isLight ? '#386f85' : '#cffafe',
      primary: {
        stroke: isLight ? '#2b7a8c' : '#67e8f9',
        glow: 'rgba(103, 232, 249, 0.42)',
        nodeFill: isLight ? '#1e5f70' : '#0b2533',
        nodeBorder: isLight ? '#246f82' : '#7dd3fc',
        nodeIcon: isLight ? '#f0fbff' : '#e0f2fe',
        labelText: isLight ? '#142b36' : '#ecf8ff',
        headerText: isLight ? '#164d5e' : '#bae6fd',
        subtitleText: isLight ? '#456f80' : '#7ea9be',
        addBg: isLight ? 'rgba(235, 248, 252, 0.72)' : 'rgba(10, 29, 41, 0.65)',
        addBorder: isLight ? 'rgba(43, 122, 140, 0.55)' : 'rgba(125, 211, 252, 0.55)',
        addText: isLight ? '#1e5f70' : '#7dd3fc',
        cardBg: isLight ? 'rgba(242, 250, 252, 0.94)' : 'rgba(9, 22, 34, 0.90)',
        cardBorder: isLight ? 'rgba(43, 122, 140, 0.45)' : 'rgba(103, 232, 249, 0.45)',
      },
      secondary: {
        stroke: isLight ? '#4f5d96' : '#a5b4fc',
        glow: 'rgba(165, 180, 252, 0.36)',
        nodeFill: isLight ? '#3b4880' : '#191d3b',
        nodeBorder: isLight ? '#4f5d96' : '#a5b4fc',
        nodeIcon: isLight ? '#f3f4ff' : '#e0e7ff',
        labelText: isLight ? '#1d223b' : '#eef0ff',
        headerText: isLight ? '#333f73' : '#c7d2fe',
        subtitleText: isLight ? '#5a638c' : '#939cc4',
        addBg: isLight ? 'rgba(238, 240, 252, 0.72)' : 'rgba(18, 22, 44, 0.65)',
        addBorder: isLight ? 'rgba(79, 93, 150, 0.55)' : 'rgba(165, 180, 252, 0.55)',
        addText: isLight ? '#3b4880' : '#c7d2fe',
        cardBg: isLight ? 'rgba(243, 244, 252, 0.94)' : 'rgba(14, 18, 36, 0.90)',
        cardBorder: isLight ? 'rgba(79, 93, 150, 0.45)' : 'rgba(165, 180, 252, 0.45)',
      },
      accent: {
        stroke: isLight ? '#2c7d70' : '#5eead4',
        glow: 'rgba(94, 234, 212, 0.38)',
        nodeFill: isLight ? '#1d5e54' : '#0c2926',
        nodeBorder: isLight ? '#2c7d70' : '#5eead4',
        nodeIcon: isLight ? '#ecfdfb' : '#ccfbf1',
        labelText: isLight ? '#102b27' : '#e6fcf8',
        headerText: isLight ? '#19544b' : '#99f6e4',
        subtitleText: isLight ? '#466e68' : '#7ea8a1',
        addBg: isLight ? 'rgba(232, 249, 246, 0.72)' : 'rgba(10, 30, 28, 0.65)',
        addBorder: isLight ? 'rgba(44, 125, 112, 0.55)' : 'rgba(94, 234, 212, 0.55)',
        addText: isLight ? '#1d5e54' : '#99f6e4',
        cardBg: isLight ? 'rgba(239, 250, 248, 0.94)' : 'rgba(9, 24, 22, 0.90)',
        cardBorder: isLight ? 'rgba(44, 125, 112, 0.45)' : 'rgba(94, 234, 212, 0.45)',
      },
      leafColors: {
        maple: { fill: '#194d66', stroke: '#7dd3fc', vein: '#e0f2fe' },
        oak: { fill: '#224563', stroke: '#93c5fd', vein: '#dbeafe' },
        ginkgo: { fill: '#1c5a5c', stroke: '#5eead4', vein: '#ccfbf1' },
        birch: { fill: '#2f3e6e', stroke: '#a5b4fc', vein: '#e0e7ff' },
      },
    };
  }

  if (skinId === 'ember') {
    return {
      skinId: 'ember',
      themeId,
      label: 'Obsidian Ember',
      shortLabel: 'Ember',
      description: 'Twilight copper nebula with hexagonal etched runestones',
      nodeShape: 'hex-rune',
      connectorStyle: 'copper-wire',
      backdropFallbackCss: isLight
        ? 'radial-gradient(ellipse 80% 60% at 25% 25%, #f0e6db 0%, #e1d2c1 55%, #d1bfa9 100%)'
        : 'radial-gradient(ellipse 70% 55% at 20% 20%, #2d1d16 0%, #16100d 55%, #0c0908 100%)',
      frameBorder: isLight ? 'rgba(130, 86, 52, 0.34)' : 'rgba(218, 152, 98, 0.28)',
      ambientStarColor: isLight ? '#825634' : '#f3d2b0',
      primary: {
        stroke: isLight ? '#9c5a2c' : '#e0a26c',
        glow: 'rgba(224, 162, 108, 0.38)',
        nodeFill: isLight ? '#7d441e' : '#241711',
        nodeBorder: isLight ? '#9c5a2c' : '#e0a26c',
        nodeIcon: isLight ? '#fff5eb' : '#fde2c4',
        labelText: isLight ? '#2b1c12' : '#f5ebe0',
        headerText: isLight ? '#6e3a16' : '#f0c496',
        subtitleText: isLight ? '#75563e' : '#bba087',
        addBg: isLight ? 'rgba(248, 240, 232, 0.72)' : 'rgba(28, 18, 13, 0.68)',
        addBorder: isLight ? 'rgba(156, 90, 44, 0.55)' : 'rgba(224, 162, 108, 0.55)',
        addText: isLight ? '#7d441e' : '#f0c496',
        cardBg: isLight ? 'rgba(249, 243, 236, 0.94)' : 'rgba(22, 15, 11, 0.90)',
        cardBorder: isLight ? 'rgba(156, 90, 44, 0.45)' : 'rgba(224, 162, 108, 0.48)',
      },
      secondary: {
        stroke: isLight ? '#2d6e73' : '#7ac2c6',
        glow: 'rgba(122, 194, 198, 0.34)',
        nodeFill: isLight ? '#1f5357' : '#112224',
        nodeBorder: isLight ? '#2d6e73' : '#7ac2c6',
        nodeIcon: isLight ? '#edf8f9' : '#cef0f2',
        labelText: isLight ? '#132a2c' : '#e5f2f2',
        headerText: isLight ? '#1f5357' : '#9ed4d6',
        subtitleText: isLight ? '#486a6d' : '#85a6a8',
        addBg: isLight ? 'rgba(236, 246, 247, 0.72)' : 'rgba(14, 24, 26, 0.68)',
        addBorder: isLight ? 'rgba(45, 110, 115, 0.55)' : 'rgba(122, 194, 198, 0.55)',
        addText: isLight ? '#1f5357' : '#9ed4d6',
        cardBg: isLight ? 'rgba(242, 248, 248, 0.94)' : 'rgba(12, 20, 22, 0.90)',
        cardBorder: isLight ? 'rgba(45, 110, 115, 0.45)' : 'rgba(122, 194, 198, 0.48)',
      },
      accent: {
        stroke: isLight ? '#8f4739' : '#d68272',
        glow: 'rgba(214, 130, 114, 0.35)',
        nodeFill: isLight ? '#733529' : '#261412',
        nodeBorder: isLight ? '#8f4739' : '#d68272',
        nodeIcon: isLight ? '#fff2f0' : '#fad4cd',
        labelText: isLight ? '#2b1612' : '#f5e7e4',
        headerText: isLight ? '#6b2f24' : '#e8a89c',
        subtitleText: isLight ? '#754f48' : '#b8948e',
        addBg: isLight ? 'rgba(248, 238, 236, 0.72)' : 'rgba(28, 15, 14, 0.68)',
        addBorder: isLight ? 'rgba(143, 71, 57, 0.55)' : 'rgba(214, 130, 114, 0.55)',
        addText: isLight ? '#733529' : '#e8a89c',
        cardBg: isLight ? 'rgba(249, 241, 240, 0.94)' : 'rgba(22, 13, 12, 0.90)',
        cardBorder: isLight ? 'rgba(143, 71, 57, 0.45)' : 'rgba(214, 130, 114, 0.48)',
      },
      leafColors: {
        maple: { fill: '#6e371f', stroke: '#e0a26c', vein: '#fde2c4' },
        oak: { fill: '#573620', stroke: '#c98e59', vein: '#f0cfa8' },
        ginkgo: { fill: '#614a22', stroke: '#d6b467', vein: '#f7e5b5' },
        birch: { fill: '#35484a', stroke: '#7ac2c6', vein: '#cef0f2' },
      },
    };
  }

  // Default: Cosmic Starfield (matches constellations_menu_2d1338ad.png).
  return {
    skinId: 'cosmic',
    themeId,
    label: 'Cosmic Starfield',
    shortLabel: 'Cosmic',
    description: 'Deep space nebula sky with glowing neural constellations and star badges',
    nodeShape: 'star-badge',
    connectorStyle: 'starlight',
    backdropFallbackCss: isLight
      ? 'radial-gradient(ellipse 80% 60% at 30% 25%, #e6edf6 0%, #d4deec 52%, #c2cfe2 100%)'
      : 'radial-gradient(ellipse 72% 58% at 24% 32%, #132544 0%, #091124 48%, #040711 100%)',
    frameBorder: isLight ? 'rgba(42, 88, 132, 0.30)' : 'rgba(120, 178, 232, 0.30)',
    ambientStarColor: isLight ? '#2a5a85' : '#e2f1ff',
    primary: {
      stroke: isLight ? '#1c6ea4' : '#67c8f9',
      glow: 'rgba(56, 189, 248, 0.55)',
      nodeFill: isLight ? '#0f4f7a' : '#082c47',
      nodeBorder: isLight ? '#1c6ea4' : '#38bdf8',
      nodeIcon: isLight ? '#f0faff' : '#c9eeff',
      labelText: isLight ? '#0f273b' : '#f1f7fc',
      headerText: isLight ? '#104970' : '#bae6fd',
      subtitleText: isLight ? '#456a87' : '#8cb3cc',
      addBg: isLight ? 'rgba(232, 244, 252, 0.72)' : 'rgba(8, 24, 42, 0.65)',
      addBorder: isLight ? 'rgba(28, 110, 164, 0.52)' : 'rgba(96, 198, 248, 0.52)',
      addText: isLight ? '#0f4f7a' : '#7dd3fc',
      cardBg: isLight ? 'rgba(241, 247, 252, 0.94)' : 'rgba(10, 22, 38, 0.88)',
      cardBorder: isLight ? 'rgba(28, 110, 164, 0.45)' : 'rgba(72, 186, 240, 0.62)',
    },
    secondary: {
      stroke: isLight ? '#a16207' : '#f2b166',
      glow: 'rgba(245, 158, 11, 0.46)',
      nodeFill: isLight ? '#8a4b0b' : '#361f0a',
      nodeBorder: isLight ? '#b45309' : '#f5a64b',
      nodeIcon: isLight ? '#fff8eb' : '#ffd8a8',
      labelText: isLight ? '#301d07' : '#fdf1e1',
      headerText: isLight ? '#92400e' : '#f5c082',
      subtitleText: isLight ? '#7a5a32' : '#c9a67e',
      addBg: isLight ? 'rgba(252, 244, 230, 0.72)' : 'rgba(34, 22, 11, 0.65)',
      addBorder: isLight ? 'rgba(180, 83, 9, 0.55)' : 'rgba(245, 166, 75, 0.52)',
      addText: isLight ? '#92400e' : '#f5c082',
      cardBg: isLight ? 'rgba(252, 247, 238, 0.94)' : 'rgba(28, 18, 10, 0.88)',
      cardBorder: isLight ? 'rgba(180, 83, 9, 0.45)' : 'rgba(245, 166, 75, 0.58)',
    },
    accent: {
      stroke: isLight ? '#5b4ca0' : '#a79bfa',
      glow: 'rgba(167, 155, 250, 0.46)',
      nodeFill: isLight ? '#43387d' : '#1b163b',
      nodeBorder: isLight ? '#5b4ca0' : '#a79bfa',
      nodeIcon: isLight ? '#f4f2ff' : '#e4e0ff',
      labelText: isLight ? '#1c1836' : '#f0eeff',
      headerText: isLight ? '#43387d' : '#c9c1ff',
      subtitleText: isLight ? '#615987' : '#9c95c2',
      addBg: isLight ? 'rgba(240, 238, 252, 0.72)' : 'rgba(20, 16, 42, 0.65)',
      addBorder: isLight ? 'rgba(91, 76, 160, 0.55)' : 'rgba(167, 155, 250, 0.55)',
      addText: isLight ? '#43387d' : '#c9c1ff',
      cardBg: isLight ? 'rgba(245, 244, 252, 0.94)' : 'rgba(16, 14, 34, 0.88)',
      cardBorder: isLight ? 'rgba(91, 76, 160, 0.45)' : 'rgba(167, 155, 250, 0.55)',
    },
    leafColors: {
      maple: { fill: '#103b5c', stroke: '#38bdf8', vein: '#bae6fd' },
      oak: { fill: '#183459', stroke: '#60a5fa', vein: '#dbeafe' },
      ginkgo: { fill: '#3d2a11', stroke: '#f5a64b', vein: '#fde68a' },
      birch: { fill: '#282150', stroke: '#a79bfa', vein: '#e0e7ff' },
    },
  };
}
