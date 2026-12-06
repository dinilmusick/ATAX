import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ChevronLeft,
  Crosshair,
  Layers,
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
  computeVisionSimilarity,
  projectDomainTagsTo3D,
  resolveVisionTagEntries,
  suggestCapabilitiesForVision,
  type AutocompleteNodeCandidate,
  type AutocompleteNodeSuggestion,
  type AutocompleteTagSuggestion,
} from '../utils/domainSpace';
import type {
  AttachedCapabilityItem,
  CapabilityRecord,
  CapabilitySuggestionItem,
  DomainCoordinate3D,
  GoalGraphNodeData,
  GroupingBoxItem,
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

  // Build current-level 3D entities (preserving strict Vision -> Goal -> Task nesting)
  const spaceEntities = useMemo<SpaceEntityItem[]>(() => {
    if (scope.level === 'root') {
      return visions.map((v, idx) => {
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
    }

    if (scope.level === 'vision') {
      const scopedGoals = goals.filter((g) => g.visionId === scope.visionId);
      return scopedGoals.map((g, idx) => {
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
    }

    const scopedTasks = tasks.filter((t) => t.goalId === scope.goalId);
    return scopedTasks.map((t, idx) => {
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
  }, [scope, visions, goals, tasks]);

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
  }, []);

  // Main ultra-lightweight Canvas 2D 2.5D billboard + starry sky render loop
  // Throttled to ~18fps when idle (gentle space drift) and 60fps during WASD/drag/fly-to for old Mac Mini safety
  useEffect(() => {
    let rafId = 0;
    let lastTime = performance.now();
    let lastDrawTime = 0;

    const drawMinimap = (cam: FirstPersonCamera, basis: ReturnType<typeof getCameraBasis>) => {
      const mini = minimapRef.current;
      if (!mini) return;
      const ctx = mini.getContext('2d');
      if (!ctx) return;
      const w = mini.width;
      const h = mini.height;
      const half = DOMAIN_SPACE_WORLD_RADIUS * 1.45;
      const toMiniX = (wx: number) => ((wx + half) / (half * 2)) * w;
      const toMiniY = (wz: number) => ((wz + half) / (half * 2)) * h;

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
        ctx.arc(bx, by, 6, 0, Math.PI * 2);
        ctx.strokeStyle = '#38BDF8';
        ctx.lineWidth = 1.5;
        ctx.stroke();
      }

      // Nodes
      for (const entity of spaceEntities) {
        const nx = toMiniX(entity.coord.x);
        const ny = toMiniY(entity.coord.z);
        const isSel = entity.id === selectedNodeId;
        ctx.beginPath();
        ctx.arc(nx, ny, isSel ? 4.2 : 2.8, 0, Math.PI * 2);
        ctx.fillStyle = isSel
          ? '#F59E0B'
          : entity.status === 'blocked'
            ? '#EF4444'
            : entity.status === 'completed'
              ? '#22C55E'
              : theme.tokens.accent || '#38BDF8';
        ctx.fill();
      }

      // Camera position + view cone
      const cx = Math.max(6, Math.min(w - 6, toMiniX(cam.x)));
      const cy = Math.max(6, Math.min(h - 6, toMiniY(cam.z)));
      const dirAngle = Math.atan2(basis.fz, basis.fx);
      ctx.beginPath();
      ctx.moveTo(cx, cy);
      ctx.arc(cx, cy, 18, dirAngle - 0.42, dirAngle + 0.42);
      ctx.closePath();
      ctx.fillStyle = 'rgba(56, 189, 248, 0.22)';
      ctx.fill();

      ctx.beginPath();
      ctx.arc(cx, cy, 3.5, 0, Math.PI * 2);
      ctx.fillStyle = '#FFFFFF';
      ctx.fill();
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

      // 7. Render 2.5D Camera-Facing Pixel-Art Sprite Billboards
      for (const b of billboards) {
        if (!b.visible) continue;
        const isSelected = b.item.id === selectedNodeId;
        const isHovered = b.item.id === hoveredId;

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

  const handlePointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    e.currentTarget.setPointerCapture(e.pointerId);
    flyTargetRef.current = null;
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
    const drag = dragRef.current;
    if (drag?.active) {
      const dx = e.clientX - drag.startX;
      const dy = e.clientY - drag.startY;
      if (Math.hypot(dx, dy) > 3) drag.moved = true;
      if (drag.mode === 'look') {
        cameraRef.current = {
          ...drag.startCam,
          yaw: drag.startCam.yaw - dx * 0.0055,
          pitch: Math.max(-1.35, Math.min(1.35, drag.startCam.pitch - dy * 0.0055)),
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
    const hit = pickEntityAt(e.clientX, e.clientY);
    setHoveredId(hit ? hit.id : null);
  };

  const handlePointerUp = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const drag = dragRef.current;
    dragRef.current = null;
    if (drag && !drag.moved) {
      const hit = pickEntityAt(e.clientX, e.clientY);
      onSelectNode(hit ? hit.id : null);
    }
  };

  const handleDoubleClick = (e: React.MouseEvent<HTMLCanvasElement>) => {
    const hit = pickEntityAt(e.clientX, e.clientY);
    if (!hit) return;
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
      className="relative w-full h-full overflow-hidden select-none"
      style={{ background: theme.spaceBackdrop?.skyTop || theme.tokens.canvas || '#040711' }}
      data-testid="visions-domain-space-3d"
    >
      <canvas
        ref={canvasRef}
        className="absolute inset-0 w-full h-full cursor-grab active:cursor-grabbing"
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onDoubleClick={handleDoubleClick}
        onWheel={handleWheel}
        onContextMenu={(e) => e.preventDefault()}
      />

      {/* Minimal Floating Search & Autocomplete Input (NO top toolbar) */}
      <div className="absolute top-3 left-1/2 -translate-x-1/2 z-20 flex items-center gap-2 w-[min(520px,calc(100%-24px))]">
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

      {/* Clickable 3D Minimap (Bottom-Right) */}
      <div
        className="absolute bottom-3 right-3 z-20 rounded-lg border overflow-hidden shadow-xl backdrop-blur-md"
        style={{
          borderColor: theme.tokens.nodeBorder || 'rgba(148,163,184,0.3)',
          background: `${theme.tokens.canvasPanel || '#0F172A'}CC`,
        }}
        title="Click or drag on minimap to fly to any point in 3D space"
      >
        <canvas
          ref={minimapRef}
          width={156}
          height={156}
          className="block w-[156px] h-[156px] cursor-crosshair"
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
        />
        <div
          className="px-2 py-1 text-[9px] font-mono flex items-center justify-between border-t border-white/10"
          style={{ color: theme.tokens.textMuted || '#94A3B8' }}
        >
          <span>{levelLabel} ({spaceEntities.length})</span>
          <span>WASD · Drag · Click map</span>
        </div>
      </div>

      {/* Compact Node Inspector (only shown when a node is selected) */}
      {selectedEntity && (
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

          {selectedEntity.level === 'vision' && (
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
