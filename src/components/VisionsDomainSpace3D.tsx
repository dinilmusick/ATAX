import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
  ChevronLeft,
  Crosshair,
  Layers,
  Maximize2,
  Minimize2,
  Plus,
  Search,
  Sparkles,
  Tag,
  Wand2,
  X,
} from 'lucide-react';
import { useATAXTheme } from '../theme/ATAXTheme';
import {
  getSpriteIconPack,
  resolveNodeSpriteState,
  type SpriteRoleKey,
} from '../utils/spriteIcons';
import {
  DEFAULT_VISION_SIMILARITY_WEIGHTS,
  DOMAIN_SPACE_PROJECTION_VERSION,
  DOMAIN_SPACE_WORLD_RADIUS,
  autocompleteDomainSpace,
  canonicalizeDomainTag,
  computeResponsiveMinimapSize,
  computeVisionSimilarity,
  extractContextDomainTags,
  projectDomainTagsTo3D,
  resolveVisionTagEntries,
  suggestCapabilitiesForVision,
  type AutocompleteNodeCandidate,
  type AutocompleteNodeSuggestion,
  type AutocompleteTagSuggestion,
} from '../utils/domainSpace';
import type {
  AgentAttentionBeacon,
  AttachedCapabilityItem,
  CapabilityRecord,
  CapabilitySuggestionItem,
  DomainCoordinate3D,
  GoalGraphNodeData,
  GroupingBoxItem,
  StickyNoteItem,
  TaskGraphNodeData,
  VisionGoalTaskEdge,
  VisionGraphNodeData,
  VisionSimilarityBreakdown,
  VisionSimilarityWeights,
} from '../types/substrate';

export type SpaceHierarchyScope =
  | { level: 'root' }
  | { level: 'vision'; visionId: string }
  | { level: 'goal'; visionId: string | null; goalId: string };

interface VisionsDomainSpace3DProps {
  scope: SpaceHierarchyScope;
  visions: VisionGraphNodeData[];
  goals: GoalGraphNodeData[];
  tasks: TaskGraphNodeData[];
  edges: VisionGoalTaskEdge[];
  groupBoxes: GroupingBoxItem[];
  stickyNotes?: StickyNoteItem[];
  agentAttention?: AgentAttentionBeacon | null;
  capabilities: CapabilityRecord[];
  attachedCapabilities: AttachedCapabilityItem[];
  selectedNodeId: string | null;
  onSelectNode: (nodeId: string | null) => void;
  onScopeChange: (nextScope: SpaceHierarchyScope) => void;
  onAttachCapability?: (vision: VisionGraphNodeData, suggestion: CapabilitySuggestionItem) => Promise<void> | void;
  onUpdateNodeTags?: (level: 'vision' | 'goal' | 'task', nodeId: string, tags: string[]) => Promise<void> | void;
}

interface SpaceEntityItem {
  id: string;
  level: 'vision' | 'goal' | 'task';
  readableKey: string;
  title: string;
  description: string;
  status: string;
  spriteRole: SpriteRoleKey;
  bodyRole: string;
  childCountLabel: string | null;
  domainTags: string[];
  coord: DomainCoordinate3D;
  vision?: VisionGraphNodeData;
  goal?: GoalGraphNodeData;
  task?: TaskGraphNodeData;
  stickyNote?: StickyNoteItem;
  salience?: number;
}

interface ProjectedBillboard {
  item: SpaceEntityItem;
  screenX: number;
  screenY: number;
  depth: number;
  cardW: number;
  cardH: number;
  spriteSize: number;
  visible: boolean;
  lod: 0 | 1 | 2;
}

interface FirstPersonCamera {
  x: number;
  y: number;
  z: number;
  yaw: number;
  pitch: number;
}

interface StarParticle {
  x: number;
  y: number;
  z: number;
  size: number;
  phase: number;
  speed: number;
}

const DEFAULT_FP_CAMERA: FirstPersonCamera = {
  x: 0,
  y: 120,
  z: 760,
  yaw: 0,
  pitch: -0.14,
};

const STAR_FIELD_RADIUS = 1600;

function buildStarfield(count: number): StarParticle[] {
  const stars: StarParticle[] = [];
  let seed = 0x5f3759df;
  const nextRand = () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 0xffffffff;
  };
  for (let i = 0; i < count; i += 1) {
    const u = nextRand() * 2 - 1;
    const theta = nextRand() * Math.PI * 2;
    const r = STAR_FIELD_RADIUS * (0.45 + 0.55 * Math.cbrt(nextRand()));
    const s = Math.sqrt(Math.max(0, 1 - u * u));
    stars.push({
      x: r * s * Math.cos(theta),
      y: r * u,
      z: r * s * Math.sin(theta),
      size: 0.8 + nextRand() * 1.8,
      phase: nextRand() * Math.PI * 2,
      speed: 0.4 + nextRand() * 1.1,
    });
  }
  return stars;
}

function getCameraBasis(cam: FirstPersonCamera) {
  const cosPitch = Math.cos(cam.pitch);
  const sinPitch = Math.sin(cam.pitch);
  const sinYaw = Math.sin(cam.yaw);
  const cosYaw = Math.cos(cam.yaw);
  // Forward looks along -Z when yaw=0, pitch=0
  const fx = -sinYaw * cosPitch;
  const fy = sinPitch;
  const fz = -cosYaw * cosPitch;
  // Right vector
  const rx = cosYaw;
  const ry = 0;
  const rz = -sinYaw;
  // Up = right x forward
  const ux = ry * fz - rz * fy;
  const uy = rz * fx - rx * fz;
  const uz = rx * fy - ry * fx;
  return { fx, fy, fz, rx, ry, rz, ux, uy, uz };
}

function projectToScreen(
  cam: FirstPersonCamera,
  basis: ReturnType<typeof getCameraBasis>,
  wx: number,
  wy: number,
  wz: number,
  width: number,
  height: number,
  focal: number,
): { sx: number; sy: number; depth: number; visible: boolean } {
  const dx = wx - cam.x;
  const dy = wy - cam.y;
  const dz = wz - cam.z;
  const camZ = dx * basis.fx + dy * basis.fy + dz * basis.fz;
  if (camZ <= 24) {
    return { sx: -9999, sy: -9999, depth: camZ, visible: false };
  }
  const camX = dx * basis.rx + dy * basis.ry + dz * basis.rz;
  const camY = dx * basis.ux + dy * basis.uy + dz * basis.uz;
  const scale = focal / camZ;
  const sx = width * 0.5 + camX * scale;
  const sy = height * 0.5 - camY * scale;
  const visible = sx >= -180 && sx <= width + 180 && sy >= -140 && sy <= height + 140 && camZ < 4200;
  return { sx, sy, depth: camZ, visible };
}

function detectPhoneOrTouchDevice(): boolean {
  if (typeof window === 'undefined') return false;
  const coarse = window.matchMedia?.('(pointer: coarse)')?.matches ?? false;
  const touchPoints = typeof navigator !== 'undefined' ? navigator.maxTouchPoints || 0 : 0;
  return coarse || window.innerWidth <= 768 || (touchPoints > 0 && window.innerWidth <= 960);
}

function deterministicFallbackCoord(id: string, index: number, total: number): DomainCoordinate3D {
  const angle = (index / Math.max(1, total)) * Math.PI * 2;
  const ring = 170 + (index % 3) * 85;
  const y = ((index % 5) - 2) * 55;
  return {
    x: Number((Math.cos(angle) * ring).toFixed(2)),
    y,
    z: Number((Math.sin(angle) * ring).toFixed(2)),
    projectionVersion: DOMAIN_SPACE_PROJECTION_VERSION,
    tagSignature: `layout:${id}`,
    tagCount: 0,
  };
}

export const VisionsDomainSpace3D: React.FC<VisionsDomainSpace3DProps> = ({
  scope,
  visions,
  goals,
  tasks,
  edges,
  groupBoxes,
  stickyNotes = [],
  agentAttention = null,
  capabilities,
  attachedCapabilities,
  selectedNodeId,
  onSelectNode,
  onScopeChange,
  onAttachCapability,
  onUpdateNodeTags,
}) => {
  const { theme } = useATAXTheme();
  const containerRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const minimapRef = useRef<HTMLCanvasElement | null>(null);

  const cameraRef = useRef<FirstPersonCamera>({ ...DEFAULT_FP_CAMERA });
  const flyTargetRef = useRef<FirstPersonCamera | null>(null);
  const keysRef = useRef<Set<string>>(new Set());
  const projectedRef = useRef<ProjectedBillboard[]>([]);
  const imageCacheRef = useRef<Map<string, HTMLImageElement | 'loading' | 'error'>>(new Map());
  const dragRef = useRef<{
    active: boolean;
    mode: 'look' | 'pan';
    startX: number;
    startY: number;
    startCam: FirstPersonCamera;
    moved: boolean;
  } | null>(null);
  const minimapDragRef = useRef(false);
  const activePointersRef = useRef<Map<number, { x: number; y: number }>>(new Map());
  const pinchStartDistRef = useRef<number | null>(null);
  const lastTapRef = useRef<{ time: number; id: string | null }>({ time: 0, id: null });
  const joystickVecRef = useRef<{ x: number; y: number }>({ x: 0, y: 0 });
  const altitudeDirRef = useRef<number>(0);
  const joystickKnobRef = useRef<HTMLDivElement | null>(null);
  const joystickDragRef = useRef<{ pointerId: number; cx: number; cy: number; maxR: number } | null>(null);

  const [isPhoneOrTouch, setIsPhoneOrTouch] = useState<boolean>(() => detectPhoneOrTouchDevice());
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [viewportSize, setViewportSize] = useState<{ width: number; height: number }>({ width: 960, height: 640 });
  const isFullscreenRef = useRef(false);
  isFullscreenRef.current = isFullscreen;

  const minimapSize = useMemo(
    () => computeResponsiveMinimapSize(viewportSize.width, viewportSize.height, isPhoneOrTouch),
    [viewportSize.width, viewportSize.height, isPhoneOrTouch],
  );
  const minimapSizeRef = useRef(minimapSize);
  minimapSizeRef.current = minimapSize;

  const [hoveredId, setHoveredId] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [searchFocused, setSearchFocused] = useState(false);
  const [activeSuggestionIdx, setActiveSuggestionIdx] = useState(0);
  const [tagBeacon, setTagBeacon] = useState<{ slug: string; label: string; coord: DomainCoordinate3D } | null>(null);
  const [weights, setWeights] = useState<VisionSimilarityWeights>(DEFAULT_VISION_SIMILARITY_WEIGHTS);
  const [newTagInput, setNewTagInput] = useState('');
  const [savingTags, setSavingTags] = useState(false);
  const [suggestions, setSuggestions] = useState<CapabilitySuggestionItem[]>([]);
  const [catalogTags, setCatalogTags] = useState<string[]>([]);
  const [imageVersion, setImageVersion] = useState(0);

  // Fetch canonical domain tags once for richer autocomplete
  useEffect(() => {
    let cancelled = false;
    fetch('/api/domain-space/tags')
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        if (!cancelled && Array.isArray(data?.tags)) {
          setCatalogTags(data.tags.map((t: { slug?: string }) => String(t?.slug || '')).filter(Boolean));
        }
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, []);

  // Detect phone / touch access and track rendered viewport size for responsive minimap
  useEffect(() => {
    const updateDevice = () => setIsPhoneOrTouch(detectPhoneOrTouchDevice());
    updateDevice();
    window.addEventListener('resize', updateDevice);
    const mq = window.matchMedia?.('(pointer: coarse)');
    mq?.addEventListener?.('change', updateDevice);
    return () => {
      window.removeEventListener('resize', updateDevice);
      mq?.removeEventListener?.('change', updateDevice);
    };
  }, []);

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const syncSize = () => {
      const rect = el.getBoundingClientRect();
      const w = Math.max(240, Math.round(rect.width));
      const h = Math.max(240, Math.round(rect.height));
      setViewportSize((prev) =>
        Math.abs(prev.width - w) >= 4 || Math.abs(prev.height - h) >= 4 ? { width: w, height: h } : prev,
      );
    };
    syncSize();
    if (typeof ResizeObserver === 'undefined') {
      window.addEventListener('resize', syncSize);
      return () => window.removeEventListener('resize', syncSize);
    }
    const ro = new ResizeObserver(syncSize);
    ro.observe(el);
    return () => ro.disconnect();
  }, [isFullscreen]);

  // Sync native browser Fullscreen API exit (e.g. Esc) with immersive fullscreen state
  useEffect(() => {
    const onFsChange = () => {
      if (!document.fullscreenElement) {
        setIsFullscreen(false);
      }
    };
    document.addEventListener('fullscreenchange', onFsChange);
    return () => document.removeEventListener('fullscreenchange', onFsChange);
  }, []);

  const toggleFullscreen = useCallback(() => {
    setIsFullscreen((prev) => {
      const next = !prev;
      if (next) {
        onSelectNode(null);
        setSearchFocused(false);
        const host = containerRef.current;
        if (host && typeof host.requestFullscreen === 'function' && !document.fullscreenElement) {
          host.requestFullscreen().catch(() => undefined);
        }
      } else if (document.fullscreenElement && typeof document.exitFullscreen === 'function') {
        document.exitFullscreen().catch(() => undefined);
      }
      return next;
    });
  }, [onSelectNode]);

  const stars = useMemo(
    () => buildStarfield(Math.min(180, theme.spaceBackdrop?.starCount ?? 160)),
    [theme.spaceBackdrop?.starCount],
  );

  // Active breadcrumb context
  const activeVision = useMemo(
    () =>
      scope.level === 'vision'
        ? visions.find((v) => v.id === scope.visionId) || null
        : scope.level === 'goal' && scope.visionId
          ? visions.find((v) => v.id === scope.visionId) || null
          : null,
    [scope, visions],
  );
  const activeGoal = useMemo(
    () => (scope.level === 'goal' ? goals.find((g) => g.id === scope.goalId) || null : null),
    [scope, goals],
  );

  // Build current-level 3D entities (preserving strict Vision -> Goal -> Task nesting + semantic memory sticky notes)
  const spaceEntities = useMemo<SpaceEntityItem[]>(() => {
    const activeNotes: SpaceEntityItem[] = stickyNotes
      .filter((n) => !n.archived && !n.supersededBy && !n.isHeartbeat)
      .filter((n) => {
        if (scope.level === 'root') return !n.scopeKey || n.scopeKey === 'visions:root' || n.scopeKey === 'root';
        if (scope.level === 'vision') return n.scopeKey === `visions:vision:${scope.visionId}` || n.scopeKey === 'visions:root';
        return n.scopeKey === `visions:goal:${scope.goalId}`;
      })
      .map((note, idx) => {
        const explicit = Array.isArray(note.domainTags) ? note.domainTags : [];
        const derived =
          explicit.length > 0
            ? []
            : extractContextDomainTags(`${note.name || ''} ${note.text || ''}`, { maxTags: 5 }).map((t) => t.slug);
        const tags = Array.from(new Set([...explicit, ...derived]));
        const computed =
          note.domainCoordinate && typeof note.domainCoordinate.x === 'number'
            ? note.domainCoordinate
            : projectDomainTagsTo3D(tags);
        const coord = computed.tagCount > 0 ? computed : deterministicFallbackCoord(note.id, idx + 7, stickyNotes.length + 7);
        const isRule = note.noteType === 'rule_set';
        return {
          id: note.id,
          level: scope.level === 'root' ? 'vision' : scope.level === 'vision' ? 'goal' : 'task',
          readableKey: isRule ? 'RULE' : note.noteType === 'memory' ? 'MEM' : 'NOTE',
          title: note.name || (isRule ? 'Rule Set' : 'Memory Note'),
          description: note.text || '',
          status: isRule ? 'rule_set' : note.noteType === 'memory' ? 'memory' : 'context',
          spriteRole: 'vision',
          bodyRole: 'vision',
          childCountLabel: note.recallCount ? `recalled ${note.recallCount}×` : isRule ? `${note.rules?.length ?? 0} rules` : 'memory',
          domainTags: tags,
          coord,
          stickyNote: note,
          salience: typeof note.salience === 'number' ? note.salience : 1.0,
        };
      });

    if (scope.level === 'root') {
      const visionItems: SpaceEntityItem[] = visions.map((v, idx) => {
        const entries = resolveVisionTagEntries(v);
        const computed = v.domainCoordinate || projectDomainTagsTo3D(entries);
        const coord = computed.tagCount > 0 ? computed : deterministicFallbackCoord(v.id, idx, visions.length);
        return {
          id: v.id,
          level: 'vision',
          readableKey: v.readableKey,
          title: v.title,
          description: v.description || '',
          status: v.status,
          spriteRole: 'vision',
          bodyRole: 'vision',
          childCountLabel: `${v.goalsCount} ${v.goalsCount === 1 ? 'goal' : 'goals'}`,
          domainTags: entries.map((t) => t.slug),
          coord,
          vision: v,
        };
      });
      return [...visionItems, ...activeNotes];
    }

    if (scope.level === 'vision') {
      const scopedGoals = goals.filter((g) => g.visionId === scope.visionId);
      const goalItems: SpaceEntityItem[] = scopedGoals.map((g, idx) => {
        const tags = g.domainTags || [];
        const projected = projectDomainTagsTo3D(tags);
        const coord = projected.tagCount > 0 ? projected : deterministicFallbackCoord(g.id, idx, scopedGoals.length);
        return {
          id: g.id,
          level: 'goal',
          readableKey: g.readableKey,
          title: g.title,
          description: g.description || '',
          status: g.status,
          spriteRole: 'goal',
          bodyRole: 'goal',
          childCountLabel: `${g.tasksCount} ${g.tasksCount === 1 ? 'task' : 'tasks'}`,
          domainTags: tags,
          coord,
          goal: g,
        };
      });
      return [...goalItems, ...activeNotes];
    }

    const scopedTasks = tasks.filter((t) => t.goalId === scope.goalId);
    const taskItems: SpaceEntityItem[] = scopedTasks.map((t, idx) => {
      const tags = t.domainTags || [];
      const projected = projectDomainTagsTo3D(tags);
      const coord = projected.tagCount > 0 ? projected : deterministicFallbackCoord(t.id, idx, scopedTasks.length);
      const isHuman = t.executionActorType === 'human';
      return {
        id: t.id,
        level: 'task',
        readableKey: t.readableKey,
        title: t.title,
        description: t.description || '',
        status: t.status,
        spriteRole: isHuman ? 'human_task' : 'agent_task',
        bodyRole: isHuman ? 'human_task' : 'agent_task',
        childCountLabel: isHuman ? 'human' : 'agent',
        domainTags: tags,
        coord,
        task: t,
      };
    });
    return [...taskItems, ...activeNotes];
  }, [scope, visions, goals, tasks, stickyNotes]);

  const entityById = useMemo(() => {
    const m = new Map<string, SpaceEntityItem>();
    for (const e of spaceEntities) m.set(e.id, e);
    return m;
  }, [spaceEntities]);

  const selectedEntity = useMemo(
    () => (selectedNodeId ? entityById.get(selectedNodeId) || null : null),
    [entityById, selectedNodeId],
  );

  // Level-scoped fuzzy + semantic autocomplete (zero external NLP dependencies)
  const autocompleteResults = useMemo(() => {
    const candidates: AutocompleteNodeCandidate[] = spaceEntities.map((e) => ({
      id: e.id,
      level: e.level,
      readableKey: e.readableKey,
      title: e.title,
      description: e.description,
      status: e.status,
      domainTags: e.domainTags,
      coordinate: e.coord,
    }));
    return autocompleteDomainSpace(searchQuery, candidates, catalogTags, {
      maxTags: 5,
      maxNodes: 6,
    });
  }, [searchQuery, spaceEntities, catalogTags]);

  const flatSuggestions = useMemo<Array<AutocompleteTagSuggestion | AutocompleteNodeSuggestion>>(
    () => [...autocompleteResults.tags, ...autocompleteResults.nodes],
    [autocompleteResults],
  );

  useEffect(() => {
    setActiveSuggestionIdx(0);
  }, [searchQuery, scope]);

  // Reset camera smoothly when changing hierarchy level
  useEffect(() => {
    flyTargetRef.current = { ...DEFAULT_FP_CAMERA };
    setTagBeacon(null);
  }, [scope]);

  // Similarity breakdown for selected Vision
  const similarityList = useMemo<VisionSimilarityBreakdown[]>(() => {
    if (!selectedEntity?.vision) return [];
    return visions
      .filter((v) => v.id !== selectedEntity.vision!.id)
      .map((other) => computeVisionSimilarity(selectedEntity.vision!, other, weights))
      .sort((a, b) => b.aggregate - a.aggregate)
      .slice(0, 5);
  }, [selectedEntity, visions, weights]);

  // Capability autocomplete when a Vision is selected
  useEffect(() => {
    const v = selectedEntity?.vision;
    if (!v) {
      setSuggestions([]);
      return;
    }
    const attachedIds = attachedCapabilities
      .filter((a) => a.scopeKey === `visions:vision:${v.id}` || a.scopeKey === 'visions:root')
      .map((a) => a.targetId);
    setSuggestions(
      suggestCapabilitiesForVision(v, capabilities, {
        attachedCapabilityIds: attachedIds,
        limit: 5,
        minScore: 0.08,
      }),
    );
  }, [selectedEntity, attachedCapabilities, capabilities]);

  // Cached image loader for theme backdrop, 2D node bodies, and 2D pixel-art spritesheets
  const getCachedImage = useCallback((url?: string | null): HTMLImageElement | null => {
    if (!url) return null;
    const cached = imageCacheRef.current.get(url);
    if (cached instanceof HTMLImageElement) return cached;
    if (cached === 'loading' || cached === 'error') return null;
    imageCacheRef.current.set(url, 'loading');
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => {
      imageCacheRef.current.set(url, img);
      setImageVersion((v) => v + 1);
    };
    img.onerror = () => {
      imageCacheRef.current.set(url, 'error');
    };
    img.src = url;
    return null;
  }, []);

  // Preload active theme space backdrop, node bodies, and pixel sprites
  useEffect(() => {
    getCachedImage(theme.assetUrls?.['ui:space_backdrop']);
    getCachedImage(theme.assetUrls?.['node-body:vision']);
    getCachedImage(theme.assetUrls?.['node-body:goal']);
    getCachedImage(theme.assetUrls?.['node-body:agent_task']);
    getCachedImage(theme.assetUrls?.['node-body:human_task']);
    for (const role of ['vision', 'goal', 'agent_task', 'human_task'] as SpriteRoleKey[]) {
      const pack = getSpriteIconPack(theme.spriteIcons?.[role], role);
      getCachedImage(pack.sheetUrl);
    }
  }, [theme, getCachedImage]);

  const flyToCoordinate = useCallback((coord: { x: number; y: number; z: number }, distance = 360) => {
    const cam = cameraRef.current;
    const dx = coord.x - cam.x;
    const dz = coord.z - cam.z;
    const distXZ = Math.hypot(dx, dz);
    const desiredYaw = distXZ > 10 ? Math.atan2(-dx, -dz) : cam.yaw;
    flyTargetRef.current = {
      x: coord.x + Math.sin(desiredYaw) * distance,
      y: coord.y + 38,
      z: coord.z + Math.cos(desiredYaw) * distance,
      yaw: desiredYaw,
      pitch: -0.09,
    };
  }, []);

  const handleSelectSuggestion = useCallback(
    (entry: AutocompleteTagSuggestion | AutocompleteNodeSuggestion) => {
      if (entry.kind === 'domain_tag') {
        setTagBeacon({ slug: entry.slug, label: entry.label, coord: entry.coordinate });
        onSelectNode(null);
        flyToCoordinate(entry.coordinate, 380);
        setSearchQuery(`#${entry.slug}`);
      } else {
        setTagBeacon(null);
        onSelectNode(entry.id);
        flyToCoordinate(entry.coordinate, 320);
        setSearchQuery(entry.title);
      }
      setSearchFocused(false);
    },
    [flyToCoordinate, onSelectNode],
  );

  // First-person WASD keyboard listener (auto-paused when typing in inputs)
  useEffect(() => {
    const isTypingTarget = (el: EventTarget | null) => {
      if (!(el instanceof HTMLElement)) return false;
      const tag = el.tagName;
      return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || el.isContentEditable;
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (isTypingTarget(e.target)) return;
      const key = e.key.toLowerCase();
      if (key === 'f' && !e.metaKey && !e.ctrlKey && !e.altKey) {
        e.preventDefault();
        toggleFullscreen();
        return;
      }
      if (key === 'escape' && isFullscreenRef.current) {
        e.preventDefault();
        setIsFullscreen(false);
        if (document.fullscreenElement && typeof document.exitFullscreen === 'function') {
          document.exitFullscreen().catch(() => undefined);
        }
        return;
      }
      if (['w', 'a', 's', 'd', 'q', 'e', 'arrowup', 'arrowdown', 'arrowleft', 'arrowright', ' ', 'shift'].includes(key)) {
        keysRef.current.add(key);
        flyTargetRef.current = null;
      }
    };
    const onKeyUp = (e: KeyboardEvent) => {
      keysRef.current.delete(e.key.toLowerCase());
    };
    const onBlur = () => keysRef.current.clear();
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    window.addEventListener('blur', onBlur);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
      window.removeEventListener('blur', onBlur);
    };
  }, [toggleFullscreen]);

  // Main ultra-lightweight Canvas 2D 2.5D billboard + starry sky render loop
  // Throttled to ~18fps when idle (gentle space drift) and 60fps during WASD/drag/fly-to for old Mac Mini safety
  useEffect(() => {
    let rafId = 0;
    let lastTime = performance.now();
    let lastDrawTime = 0;

    const drawMinimap = (cam: FirstPersonCamera, basis: ReturnType<typeof getCameraBasis>) => {
      if (isFullscreenRef.current) return;
      const mini = minimapRef.current;
      if (!mini) return;
      const cssSize = minimapSizeRef.current;
      const dpr = Math.min(1.5, window.devicePixelRatio || 1);
      const pixelSize = Math.round(cssSize * dpr);
      if (mini.width !== pixelSize || mini.height !== pixelSize) {
        mini.width = pixelSize;
        mini.height = pixelSize;
      }
      const ctx = mini.getContext('2d');
      if (!ctx) return;
      const w = cssSize;
      const h = cssSize;
      const scale = Math.max(0.62, cssSize / 120);
      const half = DOMAIN_SPACE_WORLD_RADIUS * 1.45;
      const toMiniX = (wx: number) => ((wx + half) / (half * 2)) * w;
      const toMiniY = (wz: number) => ((wz + half) / (half * 2)) * h;

      ctx.save();
      ctx.scale(dpr, dpr);
      ctx.clearRect(0, 0, w, h);
      ctx.fillStyle = theme.mode === 'light' ? 'rgba(241,238,231,0.88)' : 'rgba(6,10,18,0.86)';
      ctx.fillRect(0, 0, w, h);

      // Subtle radar ring (not a ground grid)
      ctx.strokeStyle = theme.mode === 'light' ? 'rgba(60,60,70,0.16)' : 'rgba(148,163,184,0.16)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.arc(w * 0.5, h * 0.5, w * 0.36, 0, Math.PI * 2);
      ctx.stroke();

      // Tag beacon
      if (tagBeacon) {
        const bx = toMiniX(tagBeacon.coord.x);
        const by = toMiniY(tagBeacon.coord.z);
        ctx.beginPath();
        ctx.arc(bx, by, 5 * scale, 0, Math.PI * 2);
        ctx.strokeStyle = '#38BDF8';
        ctx.lineWidth = 1.4;
        ctx.stroke();
      }

      // Live Agent Attention Beacon on minimap
      if (agentAttention) {
        const ax = toMiniX(agentAttention.x);
        const ay = toMiniY(agentAttention.z);
        ctx.beginPath();
        ctx.arc(ax, ay, 6 * scale, 0, Math.PI * 2);
        ctx.strokeStyle = '#10B981';
        ctx.lineWidth = 1.6;
        ctx.stroke();
      }

      // Nodes
      for (const entity of spaceEntities) {
        const nx = toMiniX(entity.coord.x);
        const ny = toMiniY(entity.coord.z);
        const isSel = entity.id === selectedNodeId;
        ctx.beginPath();
        ctx.arc(nx, ny, (isSel ? 3.5 : entity.stickyNote ? 2.0 : 2.3) * scale, 0, Math.PI * 2);
        ctx.fillStyle = isSel
          ? '#F59E0B'
          : entity.stickyNote
            ? entity.stickyNote.noteType === 'rule_set'
              ? '#FB923C'
              : '#C084FC'
            : entity.status === 'blocked'
              ? '#EF4444'
              : entity.status === 'completed'
                ? '#22C55E'
                : theme.tokens.accent || '#38BDF8';
        ctx.fill();
      }

      // Camera position + view cone
      const cx = Math.max(5, Math.min(w - 5, toMiniX(cam.x)));
      const cy = Math.max(5, Math.min(h - 5, toMiniY(cam.z)));
      const dirAngle = Math.atan2(basis.fz, basis.fx);
      ctx.beginPath();
      ctx.moveTo(cx, cy);
      ctx.arc(cx, cy, 14 * scale, dirAngle - 0.42, dirAngle + 0.42);
      ctx.closePath();
      ctx.fillStyle = 'rgba(56, 189, 248, 0.24)';
      ctx.fill();

      ctx.beginPath();
      ctx.arc(cx, cy, 2.8 * scale, 0, Math.PI * 2);
      ctx.fillStyle = '#FFFFFF';
      ctx.fill();
      ctx.restore();
    };

    const drawScene = (now: number) => {
      const container = containerRef.current;
      const canvas = canvasRef.current;
      if (!container || !canvas) return;

      const rect = container.getBoundingClientRect();
      const width = Math.max(320, Math.floor(rect.width));
      const height = Math.max(280, Math.floor(rect.height));
      // Cap DPR at 1.5 to keep old Mac Mini fill-rate ultra fast and crash-free
      const dpr = Math.min(1.5, window.devicePixelRatio || 1);
      const targetW = Math.floor(width * dpr);
      const targetH = Math.floor(height * dpr);
      if (canvas.width !== targetW || canvas.height !== targetH) {
        canvas.width = targetW;
        canvas.height = targetH;
      }

      const ctx = canvas.getContext('2d');
      if (!ctx) return;

      const cam = cameraRef.current;
      const basis = getCameraBasis(cam);
      const focal = Math.min(width, height) * 0.92;

      ctx.save();
      ctx.scale(dpr, dpr);

      // 1. Native Theme Space Backdrop (sky/space asset)
      const backdropImg = getCachedImage(theme.assetUrls?.['ui:space_backdrop']);
      if (backdropImg) {
        ctx.drawImage(backdropImg, 0, 0, width, height);
      } else {
        const grad = ctx.createLinearGradient(0, 0, 0, height);
        grad.addColorStop(0, theme.spaceBackdrop?.skyTop || '#040711');
        grad.addColorStop(1, theme.spaceBackdrop?.skyBottom || theme.tokens.canvas || '#0B101B');
        ctx.fillStyle = grad;
        ctx.fillRect(0, 0, width, height);
      }

      // 2. Dynamic Starry Sky (lightweight 3D parallax starfield, no ground grid)
      const starColor = theme.spaceBackdrop?.starColor || '#E2E8F0';
      const driftSec = now * 0.00018;
      ctx.fillStyle = starColor;
      for (let i = 0; i < stars.length; i += 1) {
        const s = stars[i];
        // Infinite wrap around camera so stars surround you as you travel through space
        const rx = (((s.x - cam.x * 0.35 + STAR_FIELD_RADIUS) % (STAR_FIELD_RADIUS * 2)) + STAR_FIELD_RADIUS * 2) % (STAR_FIELD_RADIUS * 2) - STAR_FIELD_RADIUS;
        const ry = (((s.y - cam.y * 0.35 + STAR_FIELD_RADIUS) % (STAR_FIELD_RADIUS * 2)) + STAR_FIELD_RADIUS * 2) % (STAR_FIELD_RADIUS * 2) - STAR_FIELD_RADIUS;
        const rz = (((s.z - cam.z * 0.35 + driftSec * 140 * s.speed + STAR_FIELD_RADIUS) % (STAR_FIELD_RADIUS * 2)) + STAR_FIELD_RADIUS * 2) % (STAR_FIELD_RADIUS * 2) - STAR_FIELD_RADIUS;

        const cz = rx * basis.fx + ry * basis.fy + rz * basis.fz;
        if (cz <= 40) continue;
        const cx = rx * basis.rx + ry * basis.ry + rz * basis.rz;
        const cy = rx * basis.ux + ry * basis.uy + rz * basis.uz;
        const sc = focal / cz;
        const sx = width * 0.5 + cx * sc;
        const sy = height * 0.5 - cy * sc;
        if (sx < -4 || sx > width + 4 || sy < -4 || sy > height + 4) continue;

        const twinkle = 0.42 + 0.52 * Math.sin(now * 0.0018 * s.speed + s.phase);
        ctx.globalAlpha = Math.max(0.15, Math.min(0.95, twinkle * (1 - cz / (STAR_FIELD_RADIUS * 2.2))));
        const sz = Math.max(1, s.size * (680 / Math.max(220, cz)));
        ctx.fillRect(sx, sy, sz, sz);
      }
      ctx.globalAlpha = 1;

      // 3. Project current-level entities + frustum culling + 3-tier distance LOD
      const billboards: ProjectedBillboard[] = [];
      for (const item of spaceEntities) {
        const p = projectToScreen(cam, basis, item.coord.x, item.coord.y, item.coord.z, width, height, focal);
        const perspective = Math.max(0.28, Math.min(1.55, 580 / Math.max(120, p.depth)));
        const isSelected = item.id === selectedNodeId;
        const isHovered = item.id === hoveredId;
        const cardW = Math.round(168 * perspective);
        const cardH = Math.round(76 * perspective);
        const spriteSize = Math.round(40 * perspective);
        const lod: 0 | 1 | 2 =
          isSelected || isHovered
            ? 0
            : p.depth < 920
              ? 0
              : p.depth < 1750
                ? 1
                : 2;

        billboards.push({
          item,
          screenX: p.sx,
          screenY: p.sy,
          depth: p.depth,
          cardW,
          cardH,
          spriteSize,
          visible: p.visible,
          lod,
        });
      }
      // Painter's algorithm: far-to-near
      billboards.sort((a, b) => b.depth - a.depth);
      projectedRef.current = billboards;

      // 4. Subtle edges between visible entities at the current level
      if (edges.length > 0) {
        const byIdProj = new Map(billboards.map((b) => [b.item.id, b]));
        ctx.lineWidth = 1.25;
        ctx.strokeStyle = `${theme.tokens.edge || '#64748B'}66`;
        ctx.beginPath();
        for (const edge of edges) {
          const src = byIdProj.get(edge.source);
          const dst = byIdProj.get(edge.target);
          if (!src?.visible || !dst?.visible) continue;
          ctx.moveTo(src.screenX, src.screenY);
          ctx.lineTo(dst.screenX, dst.screenY);
        }
        ctx.stroke();
      }

      // 5. Auto-group translucent space regions (at Visions root)
      if (scope.level === 'root') {
        const autoGroups = groupBoxes.filter((g) => g.scopeKey === 'visions:root' && g.autoGenerated);
        const byIdProj = new Map(billboards.map((b) => [b.item.id, b]));
        for (const grp of autoGroups) {
          const members = (grp.memberVisionIds || [])
            .map((id) => byIdProj.get(id))
            .filter((b): b is ProjectedBillboard => Boolean(b?.visible));
          if (members.length < 2) continue;
          const cx = members.reduce((s, m) => s + m.screenX, 0) / members.length;
          const cy = members.reduce((s, m) => s + m.screenY, 0) / members.length;
          let maxR = 64;
          for (const m of members) {
            const d = Math.hypot(m.screenX - cx, m.screenY - cy) + m.cardW * 0.55;
            if (d > maxR) maxR = d;
          }
          ctx.beginPath();
          ctx.arc(cx, cy, maxR, 0, Math.PI * 2);
          ctx.fillStyle = `${grp.color}14`;
          ctx.fill();
          ctx.strokeStyle = `${grp.color}66`;
          ctx.lineWidth = 1.2;
          ctx.setLineDash([6, 5]);
          ctx.stroke();
          ctx.setLineDash([]);
        }
      }

      // 6. Domain Tag spatial beacon (when user selected a tag from autocomplete)
      if (tagBeacon) {
        const bp = projectToScreen(cam, basis, tagBeacon.coord.x, tagBeacon.coord.y, tagBeacon.coord.z, width, height, focal);
        if (bp.visible) {
          ctx.beginPath();
          ctx.arc(bp.sx, bp.sy, 22, 0, Math.PI * 2);
          ctx.strokeStyle = '#38BDF8';
          ctx.lineWidth = 2;
          ctx.setLineDash([4, 4]);
          ctx.stroke();
          ctx.setLineDash([]);
          ctx.font = '600 11px ui-monospace, monospace';
          ctx.fillStyle = '#38BDF8';
          ctx.textAlign = 'center';
          ctx.fillText(`#${tagBeacon.slug}`, bp.sx, bp.sy - 28);
        }
      }

      // 6b. Live MCP Agent Attention Beacon in 3D space
      if (agentAttention) {
        const ap = projectToScreen(cam, basis, agentAttention.x, agentAttention.y, agentAttention.z, width, height, focal);
        if (ap.visible) {
          const pulse = 20 + 6 * Math.sin(now * 0.004);
          ctx.beginPath();
          ctx.arc(ap.sx, ap.sy, pulse, 0, Math.PI * 2);
          ctx.strokeStyle = '#10B981';
          ctx.lineWidth = 2;
          ctx.stroke();
          ctx.font = '600 10px ui-monospace, monospace';
          ctx.fillStyle = '#34D399';
          ctx.textAlign = 'center';
          ctx.fillText(agentAttention.label || 'AI Focus', ap.sx, ap.sy - pulse - 6);
        }
      }

      // 7. Render 2.5D Camera-Facing Pixel-Art Sprite Billboards (+ Memory/Rule Sticky Notes)
      for (const b of billboards) {
        if (!b.visible) continue;
        const isSelected = b.item.id === selectedNodeId;
        const isHovered = b.item.id === hoveredId;

        if (b.item.stickyNote) {
          const note = b.item.stickyNote;
          const isRule = note.noteType === 'rule_set';
          const salienceAlpha = Math.max(0.45, Math.min(1, 0.55 + (b.item.salience ?? 1) * 0.35));
          const nw = Math.round(b.cardW * 0.86);
          const nh = Math.round(b.cardH * 0.78);
          const nx = b.screenX - nw * 0.5;
          const ny = b.screenY - nh * 0.5;
          ctx.save();
          ctx.globalAlpha = isSelected || isHovered ? 1 : salienceAlpha;
          ctx.fillStyle = isRule ? 'rgba(67, 20, 7, 0.9)' : 'rgba(30, 27, 75, 0.88)';
          ctx.strokeStyle = isSelected ? '#F59E0B' : isRule ? '#FB923C' : '#C084FC';
          ctx.lineWidth = isSelected ? 2.2 : 1.3;
          ctx.fillRect(nx, ny, nw, nh);
          ctx.strokeRect(nx, ny, nw, nh);
          // Top sticky accent bar
          ctx.fillStyle = isRule ? '#FB923C' : '#C084FC';
          ctx.fillRect(nx, ny, nw, 3);
          const titleFontPx = Math.max(9, Math.min(11, Math.round(nh * 0.2)));
          ctx.font = `600 ${titleFontPx}px ui-monospace, monospace`;
          ctx.fillStyle = '#F8FAFC';
          ctx.textAlign = 'left';
          const maxChars = Math.max(8, Math.floor((nw - 14) / (titleFontPx * 0.58)));
          const label = `${isRule ? '⚑' : '✦'} ${b.item.title}`;
          ctx.fillText(label.length > maxChars ? `${label.slice(0, maxChars - 1)}…` : label, nx + 7, ny + titleFontPx + 8);
          if (b.lod === 0 && note.text) {
            const snippetFont = Math.max(8, titleFontPx - 1);
            ctx.font = `400 ${snippetFont}px Inter, system-ui, sans-serif`;
            ctx.fillStyle = '#CBD5E1';
            const snip = note.text.replace(/\s+/g, ' ').trim();
            ctx.fillText(snip.length > maxChars + 6 ? `${snip.slice(0, maxChars + 5)}…` : snip, nx + 7, ny + nh - 8);
          }
          ctx.restore();
          continue;
        }

        const pack = getSpriteIconPack(theme.spriteIcons?.[b.item.spriteRole], b.item.spriteRole);
        const spriteState = resolveNodeSpriteState({ status: b.item.status });
        const spriteRow = pack.rowsByState[spriteState] ?? 0;
        const spriteCol =
          spriteState === 'active'
            ? Math.floor((now / 1000) * Math.min(6, pack.fps)) % pack.cols
            : 0;
        const spriteImg = getCachedImage(pack.sheetUrl);
        const bodyImg = getCachedImage(theme.assetUrls?.[`node-body:${b.item.bodyRole}`]);

        // LOD 2 (far): crisp pixel-art sprite billboard only
        if (b.lod === 2) {
          const sz = Math.max(18, b.spriteSize);
          if (spriteImg) {
            ctx.imageSmoothingEnabled = !pack.pixelated;
            ctx.drawImage(
              spriteImg,
              spriteCol * pack.frameSize,
              spriteRow * pack.frameSize,
              pack.frameSize,
              pack.frameSize,
              b.screenX - sz * 0.5,
              b.screenY - sz * 0.5,
              sz,
              sz,
            );
            ctx.imageSmoothingEnabled = true;
          } else {
            ctx.beginPath();
            ctx.arc(b.screenX, b.screenY, sz * 0.35, 0, Math.PI * 2);
            ctx.fillStyle = theme.tokens.accent || '#38BDF8';
            ctx.fill();
          }
          continue;
        }

        // LOD 0 & 1: Full 2.5D camera-facing themed node banner + crisp 2D pixel-art sprite
        const x = b.screenX - b.cardW * 0.5;
        const y = b.screenY - b.cardH * 0.5;

        if (isSelected || isHovered) {
          ctx.save();
          ctx.strokeStyle = isSelected ? '#F59E0B' : theme.tokens.nodeBorderSelected || '#38BDF8';
          ctx.lineWidth = isSelected ? 2.5 : 1.6;
          ctx.strokeRect(x - 3, y - 3, b.cardW + 6, b.cardH + 6);
          ctx.restore();
        }

        if (bodyImg) {
          ctx.drawImage(bodyImg, x, y, b.cardW, b.cardH);
        } else {
          ctx.fillStyle = theme.tokens.canvasPanel || '#141923';
          ctx.strokeStyle = theme.tokens.nodeBorder || '#475569';
          ctx.lineWidth = 1.4;
          ctx.fillRect(x, y, b.cardW, b.cardH);
          ctx.strokeRect(x, y, b.cardW, b.cardH);
        }

        // Draw crisp 2D pixel-art sprite anchored on the left of the billboard
        const spSize = Math.max(24, Math.min(b.cardH - 14, b.spriteSize));
        const spX = x + 10;
        const spY = b.screenY - spSize * 0.5;
        if (spriteImg) {
          ctx.imageSmoothingEnabled = !pack.pixelated;
          ctx.drawImage(
            spriteImg,
            spriteCol * pack.frameSize,
            spriteRow * pack.frameSize,
            pack.frameSize,
            pack.frameSize,
            spX,
            spY,
            spSize,
            spSize,
          );
          ctx.imageSmoothingEnabled = true;
        }

        // Billboard text banner (always facing camera like game HUD banners)
        const textX = spX + spSize + 8;
        const maxTextW = Math.max(40, b.cardW - (spSize + 24));
        ctx.textAlign = 'left';
        ctx.fillStyle = theme.tokens.nodeText || '#F8FAFC';
        const titleFontPx = Math.max(10, Math.min(13, Math.round(b.cardH * 0.175)));
        ctx.font = `600 ${titleFontPx}px Inter, system-ui, sans-serif`;
        const maxChars = Math.max(8, Math.floor(maxTextW / (titleFontPx * 0.56)));
        const title =
          b.item.title.length > maxChars
            ? `${b.item.title.slice(0, maxChars - 1)}…`
            : b.item.title;
        ctx.fillText(title, textX, b.screenY - (b.lod === 0 ? 4 : 0));

        if (b.lod === 0) {
          const subFontPx = Math.max(9, Math.min(10, titleFontPx - 2));
          ctx.font = `500 ${subFontPx}px ui-monospace, monospace`;
          ctx.fillStyle = theme.tokens.nodeMuted || '#94A3B8';
          const metaText = b.item.childCountLabel
            ? `${b.item.status} · ${b.item.childCountLabel}`
            : b.item.status;
          ctx.fillText(metaText.slice(0, maxChars + 4), textX, b.screenY + subFontPx + 4);
        }
      }

      ctx.restore();
      drawMinimap(cam, basis);
    };

    const tick = (now: number) => {
      const dt = Math.min(0.05, (now - lastTime) / 1000);
      lastTime = now;

      const cam = cameraRef.current;
      const keys = keysRef.current;
      let activeMotion = Boolean(dragRef.current?.active);

      // 1. First-person WASD flight
      if (keys.size > 0) {
        activeMotion = true;
        const basis = getCameraBasis(cam);
        const speed = 380 * dt;
        if (keys.has('w') || keys.has('arrowup')) {
          cam.x += basis.fx * speed;
          cam.y += basis.fy * speed;
          cam.z += basis.fz * speed;
        }
        if (keys.has('s') || keys.has('arrowdown')) {
          cam.x -= basis.fx * speed;
          cam.y -= basis.fy * speed;
          cam.z -= basis.fz * speed;
        }
        if (keys.has('d') || keys.has('arrowright')) {
          cam.x += basis.rx * speed;
          cam.z += basis.rz * speed;
        }
        if (keys.has('a') || keys.has('arrowleft')) {
          cam.x -= basis.rx * speed;
          cam.z -= basis.rz * speed;
        }
        if (keys.has('e') || keys.has(' ')) {
          cam.y += speed * 0.85;
        }
        if (keys.has('q') || keys.has('shift')) {
          cam.y -= speed * 0.85;
        }
      }

      // 1b. Phone virtual thumbstick + vertical altitude buttons
      const joy = joystickVecRef.current;
      const altDir = altitudeDirRef.current;
      if (Math.abs(joy.x) > 0.04 || Math.abs(joy.y) > 0.04 || altDir !== 0) {
        activeMotion = true;
        flyTargetRef.current = null;
        const basis = getCameraBasis(cam);
        const speed = 360 * dt;
        if (Math.abs(joy.y) > 0.04) {
          cam.x += basis.fx * -joy.y * speed;
          cam.y += basis.fy * -joy.y * speed;
          cam.z += basis.fz * -joy.y * speed;
        }
        if (Math.abs(joy.x) > 0.04) {
          cam.x += basis.rx * joy.x * speed;
          cam.z += basis.rz * joy.x * speed;
        }
        if (altDir !== 0) {
          cam.y += altDir * speed * 0.85;
        }
      }

      // 2. Smooth fly-to camera interpolation (from autocomplete or minimap click)
      const target = flyTargetRef.current;
      if (target) {
        activeMotion = true;
        const lerp = 1 - Math.exp(-7.5 * dt);
        cam.x += (target.x - cam.x) * lerp;
        cam.y += (target.y - cam.y) * lerp;
        cam.z += (target.z - cam.z) * lerp;
        cam.yaw += (target.yaw - cam.yaw) * lerp;
        cam.pitch += (target.pitch - cam.pitch) * lerp;
        if (
          Math.hypot(target.x - cam.x, target.y - cam.y, target.z - cam.z) < 2 &&
          Math.abs(target.yaw - cam.yaw) < 0.01 &&
          Math.abs(target.pitch - cam.pitch) < 0.01
        ) {
          cameraRef.current = { ...target };
          flyTargetRef.current = null;
        }
      }

      // 60fps when actively moving/flying, ~18fps gentle star drift when idle (old Mac Mini friendly)
      const minInterval = activeMotion ? 16 : 55;
      if (now - lastDrawTime >= minInterval) {
        lastDrawTime = now;
        drawScene(now);
      }

      rafId = window.requestAnimationFrame(tick);
    };

    rafId = window.requestAnimationFrame(tick);
    return () => window.cancelAnimationFrame(rafId);
  }, [
    agentAttention,
    edges,
    getCachedImage,
    groupBoxes,
    hoveredId,
    imageVersion,
    scope,
    selectedNodeId,
    spaceEntities,
    stars,
    tagBeacon,
    theme,
  ]);

  const pickEntityAt = useCallback((clientX: number, clientY: number): SpaceEntityItem | null => {
    const canvas = canvasRef.current;
    if (!canvas) return null;
    const rect = canvas.getBoundingClientRect();
    const x = clientX - rect.left;
    const y = clientY - rect.top;
    const list = projectedRef.current;
    for (let i = list.length - 1; i >= 0; i -= 1) {
      const b = list[i];
      if (!b.visible) continue;
      const halfW = b.lod === 2 ? Math.max(16, b.spriteSize * 0.6) : b.cardW * 0.5;
      const halfH = b.lod === 2 ? Math.max(16, b.spriteSize * 0.6) : b.cardH * 0.5;
      if (x >= b.screenX - halfW && x <= b.screenX + halfW && y >= b.screenY - halfH && y <= b.screenY + halfH) {
        return b.item;
      }
    }
    return null;
  }, []);

  const drillIntoEntity = useCallback(
    (hit: SpaceEntityItem) => {
      if (hit.level === 'vision') {
        onSelectNode(null);
        onScopeChange({ level: 'vision', visionId: hit.id });
      } else if (hit.level === 'goal') {
        onSelectNode(null);
        onScopeChange({
          level: 'goal',
          visionId: scope.level === 'vision' ? scope.visionId : hit.goal?.visionId ?? null,
          goalId: hit.id,
        });
      }
    },
    [onScopeChange, onSelectNode, scope],
  );

  const handlePointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    e.currentTarget.setPointerCapture(e.pointerId);
    flyTargetRef.current = null;
    activePointersRef.current.set(e.pointerId, { x: e.clientX, y: e.clientY });

    if (activePointersRef.current.size === 2) {
      const pts = Array.from(activePointersRef.current.values());
      pinchStartDistRef.current = Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y);
      dragRef.current = null;
      return;
    }

    dragRef.current = {
      active: true,
      mode: e.shiftKey || e.button === 2 ? 'pan' : 'look',
      startX: e.clientX,
      startY: e.clientY,
      startCam: { ...cameraRef.current },
      moved: false,
    };
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (activePointersRef.current.has(e.pointerId)) {
      activePointersRef.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    }

    // Two-finger pinch to fly forward / backward on phone/touch
    if (activePointersRef.current.size === 2) {
      const pts = Array.from(activePointersRef.current.values());
      const dist = Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y);
      if (pinchStartDistRef.current !== null) {
        const delta = dist - pinchStartDistRef.current;
        const cam = cameraRef.current;
        const basis = getCameraBasis(cam);
        cam.x += basis.fx * delta * 3.0;
        cam.y += basis.fy * delta * 3.0;
        cam.z += basis.fz * delta * 3.0;
      }
      pinchStartDistRef.current = dist;
      return;
    }

    const drag = dragRef.current;
    if (drag?.active) {
      const dx = e.clientX - drag.startX;
      const dy = e.clientY - drag.startY;
      if (Math.hypot(dx, dy) > 4) drag.moved = true;
      if (drag.mode === 'look') {
        const sensitivity = e.pointerType === 'touch' ? 0.0072 : 0.0055;
        cameraRef.current = {
          ...drag.startCam,
          yaw: drag.startCam.yaw - dx * sensitivity,
          pitch: Math.max(-1.35, Math.min(1.35, drag.startCam.pitch - dy * sensitivity)),
        };
      } else {
        const basis = getCameraBasis(drag.startCam);
        const scale = 1.2;
        cameraRef.current = {
          ...drag.startCam,
          x: drag.startCam.x - basis.rx * dx * scale,
          z: drag.startCam.z - basis.rz * dx * scale,
          y: drag.startCam.y + dy * scale,
        };
      }
      return;
    }
    if (e.pointerType !== 'touch') {
      const hit = pickEntityAt(e.clientX, e.clientY);
      setHoveredId(hit ? hit.id : null);
    }
  };

  const handlePointerUp = (e: React.PointerEvent<HTMLCanvasElement>) => {
    activePointersRef.current.delete(e.pointerId);
    if (activePointersRef.current.size < 2) {
      pinchStartDistRef.current = null;
    }
    const drag = dragRef.current;
    dragRef.current = null;
    if (drag && !drag.moved) {
      const hit = pickEntityAt(e.clientX, e.clientY);
      const now = performance.now();
      if (hit && e.pointerType === 'touch' && lastTapRef.current.id === hit.id && now - lastTapRef.current.time < 340) {
        lastTapRef.current = { time: 0, id: null };
        drillIntoEntity(hit);
        return;
      }
      lastTapRef.current = { time: now, id: hit ? hit.id : null };
      if (!isFullscreenRef.current) {
        onSelectNode(hit ? hit.id : null);
      } else if (hit) {
        flyToCoordinate(hit.coord, 320);
      }
    }
  };

  const handleDoubleClick = (e: React.MouseEvent<HTMLCanvasElement>) => {
    const hit = pickEntityAt(e.clientX, e.clientY);
    if (hit) drillIntoEntity(hit);
  };

  const updateJoystickFromEvent = (e: React.PointerEvent<HTMLDivElement>) => {
    const j = joystickDragRef.current;
    if (!j || j.pointerId !== e.pointerId) return;
    const rawX = e.clientX - j.cx;
    const rawY = e.clientY - j.cy;
    const dist = Math.hypot(rawX, rawY);
    const clamped = Math.min(dist, j.maxR);
    const nx = dist > 0.01 ? (rawX / dist) * (clamped / j.maxR) : 0;
    const ny = dist > 0.01 ? (rawY / dist) * (clamped / j.maxR) : 0;
    joystickVecRef.current = { x: nx, y: ny };
    if (joystickKnobRef.current) {
      joystickKnobRef.current.style.transform = `translate(${(nx * j.maxR).toFixed(1)}px, ${(ny * j.maxR).toFixed(1)}px)`;
    }
  };

  const resetJoystick = () => {
    joystickDragRef.current = null;
    joystickVecRef.current = { x: 0, y: 0 };
    if (joystickKnobRef.current) {
      joystickKnobRef.current.style.transform = 'translate(0px, 0px)';
    }
  };

  const handleWheel = (e: React.WheelEvent<HTMLCanvasElement>) => {
    e.preventDefault();
    flyTargetRef.current = null;
    const cam = cameraRef.current;
    const basis = getCameraBasis(cam);
    const step = e.deltaY > 0 ? -90 : 90;
    cam.x += basis.fx * step;
    cam.y += basis.fy * step;
    cam.z += basis.fz * step;
  };

  // Click / drag on minimap to travel to that point in 3D space
  const navigateFromMinimap = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const mini = minimapRef.current;
    if (!mini) return;
    const rect = mini.getBoundingClientRect();
    const nx = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
    const nz = Math.max(0, Math.min(1, (e.clientY - rect.top) / rect.height));
    const half = DOMAIN_SPACE_WORLD_RADIUS * 1.45;
    const wx = nx * half * 2 - half;
    const wz = nz * half * 2 - half;
    flyTargetRef.current = {
      ...cameraRef.current,
      x: wx,
      y: Math.max(-180, Math.min(260, cameraRef.current.y)),
      z: wz + 140,
    };
  };

  const handleAddExplicitTag = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedEntity) return;
    const slug = canonicalizeDomainTag(newTagInput);
    if (!slug) return;
    const nextTags = Array.from(new Set([...selectedEntity.domainTags, slug]));
    setSavingTags(true);
    try {
      await fetch('/api/domain-space/entity-tags', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          entityType: selectedEntity.level,
          entityId: selectedEntity.id,
          provenance: 'explicit',
          tags: nextTags,
        }),
      }).catch(() => undefined);
      if (onUpdateNodeTags) {
        await onUpdateNodeTags(selectedEntity.level, selectedEntity.id, nextTags);
      }
      setNewTagInput('');
    } finally {
      setSavingTags(false);
    }
  };

  const levelLabel =
    scope.level === 'root' ? 'Visions' : scope.level === 'vision' ? 'Goals' : 'Tasks';

  return (
    <div
      ref={containerRef}
      className={
        isFullscreen
          ? 'fixed inset-0 z-[100] w-screen h-screen overflow-hidden select-none'
          : 'relative w-full h-full overflow-hidden select-none'
      }
      style={{ background: theme.spaceBackdrop?.skyTop || theme.tokens.canvas || '#040711' }}
      data-testid="visions-domain-space-3d"
      data-fullscreen={isFullscreen ? 'true' : 'false'}
      data-phone-controls={isPhoneOrTouch ? 'true' : 'false'}
    >
      <canvas
        ref={canvasRef}
        className="absolute inset-0 w-full h-full cursor-grab active:cursor-grabbing touch-none"
        style={{ touchAction: 'none' }}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={handlePointerUp}
        onDoubleClick={handleDoubleClick}
        onWheel={handleWheel}
        onContextMenu={(e) => e.preventDefault()}
      />

      {/* Immersive Fullscreen Toggle (Top-Right; ultra-subtle in fullscreen game mode) */}
      <button
        type="button"
        onClick={toggleFullscreen}
        aria-label={isFullscreen ? 'Exit fullscreen mode' : 'Enter immersive fullscreen mode'}
        title={isFullscreen ? 'Exit fullscreen (Esc / F)' : 'Immersive fullscreen (F)'}
        className={`absolute top-3 right-3 z-30 inline-flex items-center justify-center rounded-lg border backdrop-blur-md transition-opacity ${
          isFullscreen
            ? 'w-9 h-9 opacity-35 hover:opacity-95 active:opacity-100'
            : 'w-9 h-9 opacity-85 hover:opacity-100 shadow-lg'
        }`}
        style={{
          background: `${theme.tokens.canvasPanel || '#0F172A'}CC`,
          borderColor: theme.tokens.nodeBorder || 'rgba(148,163,184,0.28)',
          color: theme.tokens.text || '#F8FAFC',
        }}
      >
        {isFullscreen ? <Minimize2 className="w-4 h-4" /> : <Maximize2 className="w-4 h-4" />}
      </button>

      {/* Minimal Floating Search & Autocomplete Input (hidden in immersive fullscreen mode) */}
      {!isFullscreen && (
      <div className="absolute top-3 left-1/2 -translate-x-1/2 z-20 flex items-center gap-2 w-[min(480px,calc(100%-104px))]">
        {scope.level !== 'root' && (
          <button
            type="button"
            onClick={() => {
              onSelectNode(null);
              if (scope.level === 'goal' && scope.visionId) {
                onScopeChange({ level: 'vision', visionId: scope.visionId });
              } else {
                onScopeChange({ level: 'root' });
              }
            }}
            className="shrink-0 inline-flex items-center gap-1 px-2.5 py-2 rounded-lg border text-xs font-mono backdrop-blur-md hover:bg-white/10"
            style={{
              background: `${theme.tokens.canvasPanel || '#0F172A'}E6`,
              borderColor: theme.tokens.nodeBorder || 'rgba(148,163,184,0.25)',
              color: theme.tokens.text || '#F8FAFC',
            }}
            title="Go up one hierarchy level"
          >
            <ChevronLeft className="w-3.5 h-3.5" />
            <span>{scope.level === 'goal' ? activeVision?.readableKey || 'Vision' : 'Visions'}</span>
          </button>
        )}

        <div className="relative flex-1">
          <div
            className="flex items-center gap-2 px-3 py-2 rounded-lg border backdrop-blur-md shadow-lg"
            style={{
              background: `${theme.tokens.canvasPanel || '#0F172A'}EA`,
              borderColor: searchFocused
                ? theme.tokens.nodeBorderSelected || '#38BDF8'
                : theme.tokens.nodeBorder || 'rgba(148,163,184,0.25)',
              color: theme.tokens.text || '#F8FAFC',
            }}
          >
            <Search className="w-4 h-4 opacity-65 shrink-0" />
            <input
              type="text"
              value={searchQuery}
              onFocus={() => setSearchFocused(true)}
              onBlur={() => setTimeout(() => setSearchFocused(false), 160)}
              onChange={(e) => setSearchQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'ArrowDown') {
                  e.preventDefault();
                  setActiveSuggestionIdx((idx) => Math.min(flatSuggestions.length - 1, idx + 1));
                } else if (e.key === 'ArrowUp') {
                  e.preventDefault();
                  setActiveSuggestionIdx((idx) => Math.max(0, idx - 1));
                } else if (e.key === 'Enter' && flatSuggestions[activeSuggestionIdx]) {
                  e.preventDefault();
                  handleSelectSuggestion(flatSuggestions[activeSuggestionIdx]);
                } else if (e.key === 'Escape') {
                  setSearchFocused(false);
                  (e.target as HTMLInputElement).blur();
                }
              }}
              placeholder={`Search domain tags or ${levelLabel.toLowerCase()}…`}
              aria-label={`Search domain tags or ${levelLabel}`}
              className="w-full bg-transparent text-xs outline-none placeholder:opacity-55"
            />
            {searchQuery && (
              <button
                type="button"
                onClick={() => {
                  setSearchQuery('');
                  setTagBeacon(null);
                }}
                className="p-0.5 rounded hover:bg-white/10"
                aria-label="Clear search"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            )}
          </div>

          {/* Live Autocomplete Dropdown: Domain Tags + Current-Level Nodes */}
          {searchFocused && flatSuggestions.length > 0 && (
            <div
              className="absolute left-0 right-0 mt-1.5 rounded-lg border shadow-2xl overflow-hidden backdrop-blur-md max-h-72 overflow-y-auto"
              style={{
                background: `${theme.tokens.canvasPanel || '#0F172A'}F5`,
                borderColor: theme.tokens.nodeBorder || 'rgba(148,163,184,0.25)',
                color: theme.tokens.text || '#F8FAFC',
              }}
            >
              {autocompleteResults.tags.length > 0 && (
                <div className="p-1.5">
                  <div className="px-2 py-1 text-[10px] font-mono uppercase tracking-wider opacity-60">
                    Domain Tags (Jump to 3D Region)
                  </div>
                  {autocompleteResults.tags.map((tag, idx) => {
                    const isActive = idx === activeSuggestionIdx;
                    return (
                      <button
                        key={`tag:${tag.slug}`}
                        type="button"
                        onMouseDown={(e) => {
                          e.preventDefault();
                          handleSelectSuggestion(tag);
                        }}
                        className={`w-full flex items-center justify-between gap-2 px-2 py-1.5 rounded text-left text-xs ${
                          isActive ? 'bg-white/15' : 'hover:bg-white/10'
                        }`}
                      >
                        <span className="flex items-center gap-1.5 truncate">
                          <Tag className="w-3.5 h-3.5 text-cyan-400 shrink-0" />
                          <span className="font-mono">#{tag.slug}</span>
                          <span className="opacity-60 truncate">{tag.label}</span>
                        </span>
                        <span className="text-[10px] font-mono opacity-65 shrink-0">
                          {tag.matchingNodeCount} {levelLabel.toLowerCase()}
                        </span>
                      </button>
                    );
                  })}
                </div>
              )}

              {autocompleteResults.nodes.length > 0 && (
                <div className="p-1.5 border-t border-white/10">
                  <div className="px-2 py-1 text-[10px] font-mono uppercase tracking-wider opacity-60">
                    {levelLabel} {activeGoal ? `in ${activeGoal.title}` : activeVision ? `in ${activeVision.title}` : ''}
                  </div>
                  {autocompleteResults.nodes.map((node, i) => {
                    const flatIdx = autocompleteResults.tags.length + i;
                    const isActive = flatIdx === activeSuggestionIdx;
                    return (
                      <button
                        key={`node:${node.id}`}
                        type="button"
                        onMouseDown={(e) => {
                          e.preventDefault();
                          handleSelectSuggestion(node);
                        }}
                        className={`w-full flex items-center justify-between gap-2 px-2 py-1.5 rounded text-left text-xs ${
                          isActive ? 'bg-white/15' : 'hover:bg-white/10'
                        }`}
                      >
                        <div className="min-w-0">
                          <div className="font-medium truncate">{node.title}</div>
                          {node.matchedTags.length > 0 && (
                            <div className="text-[10px] opacity-60 truncate">
                              {node.matchedTags.join(' · ')}
                            </div>
                          )}
                        </div>
                        <span className="text-[10px] font-mono text-emerald-400 shrink-0">
                          {Math.round(node.score * 100)}%
                        </span>
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
          )}
        </div>
      </div>
      )}

      {/* Phone / Touch Virtual Game Controls (Virtual Thumbstick + Altitude Lift) */}
      {isPhoneOrTouch && (
        <div
          className="absolute bottom-3 left-3 z-30 flex items-end gap-2.5 touch-none"
          style={{ touchAction: 'none' }}
          data-testid="phone-nav-controls"
        >
          {/* Virtual Thumbstick (Move Forward/Back & Strafe Left/Right) */}
          <div
            className="relative w-24 h-24 rounded-full border backdrop-blur-sm flex items-center justify-center touch-none"
            style={{
              touchAction: 'none',
              background: `${theme.tokens.canvasPanel || '#0F172A'}66`,
              borderColor: theme.tokens.nodeBorder || 'rgba(148,163,184,0.35)',
            }}
            aria-label="Touch movement joystick"
            onPointerDown={(e) => {
              e.stopPropagation();
              e.currentTarget.setPointerCapture(e.pointerId);
              const rect = e.currentTarget.getBoundingClientRect();
              joystickDragRef.current = {
                pointerId: e.pointerId,
                cx: rect.left + rect.width * 0.5,
                cy: rect.top + rect.height * 0.5,
                maxR: rect.width * 0.34,
              };
              updateJoystickFromEvent(e);
            }}
            onPointerMove={(e) => {
              e.stopPropagation();
              updateJoystickFromEvent(e);
            }}
            onPointerUp={(e) => {
              e.stopPropagation();
              resetJoystick();
            }}
            onPointerCancel={(e) => {
              e.stopPropagation();
              resetJoystick();
            }}
          >
            <div
              ref={joystickKnobRef}
              className="w-9 h-9 rounded-full border shadow-md pointer-events-none"
              style={{
                background: `${theme.tokens.accent || '#38BDF8'}55`,
                borderColor: theme.tokens.accent || '#38BDF8',
              }}
            />
          </div>

          {/* Vertical Lift Controls (Fly Up / Down) */}
          <div className="flex flex-col gap-1.5 pb-1">
            <button
              type="button"
              aria-label="Fly up"
              className="w-9 h-9 rounded-full border backdrop-blur-sm flex items-center justify-center active:scale-95 touch-none"
              style={{
                touchAction: 'none',
                background: `${theme.tokens.canvasPanel || '#0F172A'}80`,
                borderColor: theme.tokens.nodeBorder || 'rgba(148,163,184,0.35)',
                color: theme.tokens.text || '#F8FAFC',
              }}
              onPointerDown={(e) => {
                e.stopPropagation();
                e.currentTarget.setPointerCapture(e.pointerId);
                altitudeDirRef.current = 1;
              }}
              onPointerUp={(e) => {
                e.stopPropagation();
                altitudeDirRef.current = 0;
              }}
              onPointerCancel={(e) => {
                e.stopPropagation();
                altitudeDirRef.current = 0;
              }}
            >
              <ArrowUp className="w-4 h-4" />
            </button>
            <button
              type="button"
              aria-label="Fly down"
              className="w-9 h-9 rounded-full border backdrop-blur-sm flex items-center justify-center active:scale-95 touch-none"
              style={{
                touchAction: 'none',
                background: `${theme.tokens.canvasPanel || '#0F172A'}80`,
                borderColor: theme.tokens.nodeBorder || 'rgba(148,163,184,0.35)',
                color: theme.tokens.text || '#F8FAFC',
              }}
              onPointerDown={(e) => {
                e.stopPropagation();
                e.currentTarget.setPointerCapture(e.pointerId);
                altitudeDirRef.current = -1;
              }}
              onPointerUp={(e) => {
                e.stopPropagation();
                altitudeDirRef.current = 0;
              }}
              onPointerCancel={(e) => {
                e.stopPropagation();
                altitudeDirRef.current = 0;
              }}
            >
              <ArrowDown className="w-4 h-4" />
            </button>
          </div>
        </div>
      )}

      {/* Smaller, Screen-Responsive Clickable 3D Minimap (Bottom-Right, hidden in fullscreen) */}
      {!isFullscreen && (
      <div
        className="absolute bottom-3 right-3 z-20 rounded-lg border overflow-hidden shadow-xl backdrop-blur-md"
        style={{
          width: `${minimapSize}px`,
          borderColor: theme.tokens.nodeBorder || 'rgba(148,163,184,0.3)',
          background: `${theme.tokens.canvasPanel || '#0F172A'}CC`,
        }}
        title="Click or drag on minimap to fly to any point in 3D space"
      >
        <canvas
          ref={minimapRef}
          width={minimapSize}
          height={minimapSize}
          style={{ width: `${minimapSize}px`, height: `${minimapSize}px`, touchAction: 'none' }}
          className="block cursor-crosshair touch-none"
          onPointerDown={(e) => {
            e.currentTarget.setPointerCapture(e.pointerId);
            minimapDragRef.current = true;
            navigateFromMinimap(e);
          }}
          onPointerMove={(e) => {
            if (minimapDragRef.current) navigateFromMinimap(e);
          }}
          onPointerUp={() => {
            minimapDragRef.current = false;
          }}
          onPointerCancel={() => {
            minimapDragRef.current = false;
          }}
        />
        <div
          className="px-1.5 py-0.5 text-[8px] font-mono flex items-center justify-between border-t border-white/10 truncate"
          style={{ color: theme.tokens.textMuted || '#94A3B8' }}
        >
          <span className="truncate">{levelLabel} ({spaceEntities.length})</span>
          {!isPhoneOrTouch && minimapSize >= 104 && <span className="opacity-70">WASD</span>}
        </div>
      </div>
      )}

      {/* Compact Node Inspector (only shown when a node is selected and not in fullscreen) */}
      {!isFullscreen && selectedEntity && (
        <div
          className="absolute top-16 right-3 bottom-48 z-20 w-76 overflow-y-auto rounded-xl border p-3 space-y-3 backdrop-blur-md shadow-2xl"
          style={{
            background: `${theme.tokens.canvasPanel || '#0F172A'}F2`,
            borderColor: theme.tokens.nodeBorder || 'rgba(148,163,184,0.25)',
            color: theme.tokens.text || '#F8FAFC',
          }}
        >
          <div className="flex items-start justify-between gap-2">
            <div className="min-w-0">
              <div className="text-[10px] font-mono uppercase tracking-wider opacity-65">
                {selectedEntity.level} · {selectedEntity.readableKey}
              </div>
              <h3 className="text-sm font-semibold leading-snug truncate">{selectedEntity.title}</h3>
            </div>
            <button
              type="button"
              onClick={() => onSelectNode(null)}
              className="p-1 rounded hover:bg-white/10"
            >
              <X className="w-4 h-4" />
            </button>
          </div>

          {selectedEntity.stickyNote && (
            <div className="rounded-lg border border-violet-500/30 bg-violet-950/30 p-2 space-y-1.5 text-[11px]">
              <div className="flex items-center justify-between text-[10px] font-mono text-violet-300">
                <span>{selectedEntity.stickyNote.noteType === 'rule_set' ? 'REGIONAL RULE SET' : 'SPATIAL MEMORY'}</span>
                <span>salience {(selectedEntity.salience ?? 1).toFixed(2)}</span>
              </div>
              <p className="whitespace-pre-wrap leading-relaxed opacity-90">{selectedEntity.stickyNote.text}</p>
              {selectedEntity.stickyNote.sourceRef && (
                <div className="text-[9px] font-mono opacity-65 truncate">
                  source: {selectedEntity.stickyNote.sourceRef}
                </div>
              )}
            </div>
          )}

          {selectedEntity.vision && (
            <button
              type="button"
              onClick={() => {
                onSelectNode(null);
                onScopeChange({ level: 'vision', visionId: selectedEntity.id });
              }}
              className="w-full flex items-center justify-center gap-1.5 py-1.5 px-3 rounded-lg text-xs font-medium bg-emerald-500/20 border border-emerald-500/40 hover:bg-emerald-500/30"
            >
              <Layers className="w-3.5 h-3.5" />
              Enter Goals ({selectedEntity.vision?.goalsCount ?? 0})
            </button>
          )}

          {selectedEntity.level === 'goal' && (
            <button
              type="button"
              onClick={() => {
                onSelectNode(null);
                onScopeChange({
                  level: 'goal',
                  visionId: scope.level === 'vision' ? scope.visionId : selectedEntity.goal?.visionId ?? null,
                  goalId: selectedEntity.id,
                });
              }}
              className="w-full flex items-center justify-center gap-1.5 py-1.5 px-3 rounded-lg text-xs font-medium bg-emerald-500/20 border border-emerald-500/40 hover:bg-emerald-500/30"
            >
              <Layers className="w-3.5 h-3.5" />
              Enter Tasks ({selectedEntity.goal?.tasksCount ?? 0})
            </button>
          )}

          {/* 3D Coordinates */}
          <div className="rounded-lg border border-white/10 p-2 bg-black/20 space-y-1">
            <div className="flex items-center justify-between text-[10px] font-mono opacity-70">
              <span className="flex items-center gap-1">
                <Crosshair className="w-3 h-3 text-cyan-400" />
                3D Position
              </span>
              <span>{selectedEntity.coord.projectionVersion}</span>
            </div>
            <div className="grid grid-cols-3 gap-1 text-[10px] font-mono">
              <div className="px-1.5 py-0.5 rounded bg-white/5">X {selectedEntity.coord.x.toFixed(0)}</div>
              <div className="px-1.5 py-0.5 rounded bg-white/5">Y {selectedEntity.coord.y.toFixed(0)}</div>
              <div className="px-1.5 py-0.5 rounded bg-white/5">Z {selectedEntity.coord.z.toFixed(0)}</div>
            </div>
          </div>

          {/* Domain Tags */}
          <div className="space-y-1.5">
            <div className="flex items-center gap-1 text-[11px] font-semibold">
              <Tag className="w-3.5 h-3.5 text-amber-400" />
              Domain Tags ({selectedEntity.domainTags.length})
            </div>
            <div className="flex flex-wrap gap-1">
              {selectedEntity.domainTags.map((slug) => (
                <button
                  key={slug}
                  type="button"
                  onClick={() => {
                    const c = projectDomainTagsTo3D([slug]);
                    setTagBeacon({ slug, label: slug, coord: c });
                    flyToCoordinate(c, 360);
                  }}
                  className="px-2 py-0.5 rounded-full text-[10px] border border-cyan-500/35 bg-cyan-500/10 hover:bg-cyan-500/20"
                >
                  #{slug}
                </button>
              ))}
            </div>
            <form onSubmit={handleAddExplicitTag} className="flex items-center gap-1">
              <input
                type="text"
                value={newTagInput}
                onChange={(e) => setNewTagInput(e.target.value)}
                placeholder="Add domain tag…"
                className="flex-1 px-2 py-1 text-[11px] rounded border border-white/15 bg-black/25 outline-none"
              />
              <button
                type="submit"
                disabled={savingTags || !newTagInput.trim()}
                className="px-2 py-1 text-[11px] rounded border border-white/15 hover:bg-white/10 disabled:opacity-40"
              >
                <Plus className="w-3.5 h-3.5" />
              </button>
            </form>
          </div>

          {/* Nearest Visions Similarity Breakdown */}
          {selectedEntity.vision && similarityList.length > 0 && (
            <div className="space-y-1.5">
              <div className="flex items-center gap-1 text-[11px] font-semibold">
                <Sparkles className="w-3.5 h-3.5 text-violet-400" />
                Nearest Visions
              </div>
              <div className="grid grid-cols-3 gap-1 text-[9px] opacity-75">
                <label className="flex flex-col">
                  In {Math.round(weights.input * 100)}%
                  <input
                    type="range"
                    min={0}
                    max={1}
                    step={0.05}
                    value={weights.input}
                    onChange={(e) => setWeights((w) => ({ ...w, input: Number(e.target.value) }))}
                  />
                </label>
                <label className="flex flex-col">
                  Out {Math.round(weights.output * 100)}%
                  <input
                    type="range"
                    min={0}
                    max={1}
                    step={0.05}
                    value={weights.output}
                    onChange={(e) => setWeights((w) => ({ ...w, output: Number(e.target.value) }))}
                  />
                </label>
                <label className="flex flex-col">
                  Dom {Math.round(weights.domain * 100)}%
                  <input
                    type="range"
                    min={0}
                    max={1}
                    step={0.05}
                    value={weights.domain}
                    onChange={(e) => setWeights((w) => ({ ...w, domain: Number(e.target.value) }))}
                  />
                </label>
              </div>
              {similarityList.map((sim) => {
                const other = entityById.get(sim.rightVisionId);
                if (!other) return null;
                return (
                  <button
                    key={sim.rightVisionId}
                    type="button"
                    onClick={() => {
                      onSelectNode(other.id);
                      flyToCoordinate(other.coord, 320);
                    }}
                    className="w-full text-left p-1.5 rounded border border-white/10 hover:bg-white/10 text-[11px]"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="truncate">{other.title}</span>
                      <span className="font-mono text-emerald-400">{Math.round(sim.aggregate * 100)}%</span>
                    </div>
                  </button>
                );
              })}
            </div>
          )}

          {/* Capability Autocomplete for Visions */}
          {selectedEntity.vision && suggestions.length > 0 && (
            <div className="space-y-1.5">
              <div className="flex items-center gap-1 text-[11px] font-semibold">
                <Wand2 className="w-3.5 h-3.5 text-cyan-400" />
                Suggested Capabilities
              </div>
              {suggestions.map((sug) => (
                <div key={sug.capabilityId} className="p-1.5 rounded border border-white/10 bg-black/20 space-y-1">
                  <div className="flex items-center justify-between text-[11px]">
                    <span className="truncate font-medium">{sug.capabilityName}</span>
                    <span className="font-mono text-[10px] text-cyan-400">{Math.round(sug.score * 100)}%</span>
                  </div>
                  <div className="text-[10px] opacity-65">{sug.explanation}</div>
                  {onAttachCapability && (
                    <button
                      type="button"
                      onClick={() => onAttachCapability(selectedEntity.vision!, sug)}
                      className="inline-flex items-center gap-1 px-2 py-0.5 text-[10px] rounded border border-cyan-500/40 bg-cyan-500/15 hover:bg-cyan-500/25"
                    >
                      <Plus className="w-3 h-3" />
                      Attach
                    </button>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
};
