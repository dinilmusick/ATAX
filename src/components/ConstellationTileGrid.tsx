import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Brain,
  ChevronLeft,
  ChevronRight,
  Minus,
  Pencil,
  Plus,
  Sparkles,
  Trees,
} from 'lucide-react';
import { useATAXTheme } from '../theme/ATAXTheme';
import {
  computeHoverCardPlacement,
  shortConstellationLabel,
  type ConstellationMotif,
  type ConstellationTone,
} from '../utils/constellationLayout';
import {
  CAMERA_LAYER_DEPTHS,
  DEFAULT_CAMERA_ZOOM,
  MAX_CAMERA_ZOOM,
  MIN_CAMERA_ZOOM,
  accumulateScrollPan,
  clampZoom,
  computeBackdropOverscan,
  computeNavigationState,
  computePaginatedConstellationLayout,
  computeParallaxLayerTransform,
  computeZoomedNodeViewportPoint,
  stepZoom,
  type CameraPointerOffset,
} from '../utils/constellationCamera';
import {
  CONSTELLATION_THEME_OPTIONS,
  resolveConstellationThemeSkin,
  type ConstellationTonePalette,
} from '../utils/constellationThemes';
import {
  CONSTELLATION_BACKDROPS,
  ConstellationNodeFrame,
  GroupConstellationHalo,
} from './ConstellationArtwork';

export interface ConstellationTileProps {
  id: string;
  header?: React.ReactNode;
  body: React.ReactNode;
  footer?: React.ReactNode;
  className?: string;
  title?: string;
  subtitle?: string;
  description?: string;
  shortLabel?: string;
  icon?: React.ReactNode;
  meta?: string;
  ariaLabel?: string;
  selected?: boolean;
  onClick?: (event: React.MouseEvent<HTMLButtonElement>) => void;
  onDoubleClick?: () => void;
  dataAttributes?: Record<string, string>;
}

/** Data descriptor component used inside legacy renderTile callbacks. */
export function ConstellationTile({
  header,
  body,
  footer,
  className = '',
  title,
  dataAttributes,
}: ConstellationTileProps) {
  return (
    <div
      {...dataAttributes}
      className={`group relative box-border flex h-full w-full flex-col gap-1 overflow-hidden ${className}`}
      title={title}
    >
      {header !== undefined && (
        <div className="w-full min-w-0 flex shrink-0 items-center justify-between gap-2 overflow-hidden leading-tight">
          {header}
        </div>
      )}
      <div className="flex w-full min-w-0 flex-1 items-center justify-center overflow-hidden">
        <div className="h-full w-full min-w-0 overflow-hidden">{body}</div>
      </div>
      {footer !== undefined && (
        <div className="flex w-full min-w-0 shrink-0 items-center justify-between gap-2 overflow-hidden border-t border-[var(--atax-theme-node-border)] pt-1 leading-tight">
          {footer}
        </div>
      )}
    </div>
  );
}

export interface ConstellationMenuItem {
  id: string;
  title: string;
  shortLabel?: string;
  subtitle?: string;
  description?: string;
  meta?: string;
  statusLabel?: string;
  statusTone?: 'ok' | 'warn' | 'error' | 'muted';
  icon?: React.ReactNode;
  badgeColor?: string;
  detailBody?: React.ReactNode;
  selected?: boolean;
  ariaLabel?: string;
  dataAttributes?: Record<string, string>;
  onClick?: (event: React.MouseEvent<HTMLButtonElement>) => void;
  onDoubleClick?: () => void;
}

export interface ConstellationMenuGroup {
  id: string;
  label: string;
  subtitle?: string;
  description?: string;
  motif?: ConstellationMotif;
  tone?: ConstellationTone;
  items: ConstellationMenuItem[];
  onAdd?: () => void;
  addLabel?: string;
  addDataAttributes?: Record<string, string>;
}

export interface ConstellationTileGridProps<T extends { id: string } = { id: string }> {
  /** Direct multi-group API for unified spatial Constellation Menus. */
  groups?: ConstellationMenuGroup[];
  /** Legacy item-list API retained so every menu shares the same renderer. */
  items?: T[];
  onReorder?: (reorderedIds: string[]) => void;
  renderTile?: (item: T) => React.ReactNode;
  trailingSlot?: React.ReactNode;
  gridClassName?: string;
  role?: string;
  ariaLabel?: string;
  canvasTitle?: string;
  canvasSubtitle?: string;
  headerActions?: React.ReactNode;
  selectedItemId?: string | null;
  constellationForItem?: (item: T) => {
    id: string;
    label: string;
    subtitle?: string;
    description?: string;
    motif?: ConstellationMotif;
    tone?: ConstellationTone;
  };
  defaultMotif?: ConstellationMotif;
  showThemeSwitcher?: boolean;
  compact?: boolean;
  emptyText?: string;
  hoverHint?: string;
  onAdd?: () => void;
  addLabel?: string;
  onItemEdit?: (item: ConstellationMenuItem) => void;
  footerSlot?: React.ReactNode;
  canvasTestId?: string;
  /** Expand edge-to-edge behind floating app navigation and control overlays. */
  fullScreen?: boolean;
  /** Top padding offset in pixels for floating constellation controls when overlaid below app nav. */
  overlayTopOffsetPx?: number;
}

function getTonePalette(
  skin: ReturnType<typeof resolveConstellationThemeSkin>,
  tone: ConstellationTone,
): ConstellationTonePalette {
  if (tone === 'secondary') return skin.secondary;
  if (tone === 'accent') return skin.accent;
  return skin.primary;
}

function extractText(node: React.ReactNode): string {
  if (node == null || typeof node === 'boolean') return '';
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(extractText).filter(Boolean).join(' ');
  if (React.isValidElement<{ children?: React.ReactNode }>(node)) {
    return extractText(node.props?.children);
  }
  return '';
}

function extractFirstIcon(node: React.ReactNode): React.ReactNode | null {
  if (node == null || typeof node !== 'object') return null;
  if (Array.isArray(node)) {
    for (const child of node) {
      const found = extractFirstIcon(child);
      if (found) return found;
    }
    return null;
  }
  if (!React.isValidElement<Record<string, unknown>>(node)) return null;
  const props = node.props || {};
  const className = typeof props.className === 'string' ? props.className : '';
  if (props.role === 'button') return null;
  const typeName =
    typeof node.type === 'function'
      ? (node.type as { displayName?: string; name?: string }).displayName || node.type.name || ''
      : typeof node.type === 'string'
        ? node.type
        : '';

  if (
    typeName === 'ServiceBrandIcon' ||
    typeName === 'SpriteIcon' ||
    typeName === 'IntelligenceTileIcon' ||
    typeName === 'CapabilityTileGlyph' ||
    typeName === 'Brain' ||
    typeName === 'Workflow' ||
    (typeName === 'svg' && !className.includes('w-3 '))
  ) {
    return React.cloneElement(node, {
      className: className.includes('w-10') || className.includes('w-11') || className.includes('w-9')
        ? 'w-7 h-7 shrink-0'
        : className.includes('w-6')
          ? 'w-6 h-6 shrink-0'
          : className || 'w-6 h-6 shrink-0',
    });
  }

  return extractFirstIcon(props.children as React.ReactNode);
}

function extractDescriptionFromBody(node: React.ReactNode, title: string): string | undefined {
  if (node == null || typeof node !== 'object') return undefined;
  if (Array.isArray(node)) {
    for (const child of node) {
      const found = extractDescriptionFromBody(child, title);
      if (found) return found;
    }
    return undefined;
  }
  if (!React.isValidElement<{ children?: React.ReactNode; className?: string }>(node)) {
    return undefined;
  }
  if (node.type === 'p') {
    const text = extractText(node.props.children).trim();
    if (text && text !== title) return text;
  }
  return extractDescriptionFromBody(node.props.children, title);
}

function extractTrailingAddAction(trailingSlot: React.ReactNode): {
  onAdd?: () => void;
  label: string;
  dataAttrs: Record<string, string>;
} | null {
  if (!React.isValidElement<Record<string, unknown>>(trailingSlot)) return null;
  const props = trailingSlot.props || {};
  const onClick = typeof props.onClick === 'function' ? () => (props.onClick as () => void)() : undefined;
  const label =
    (typeof props['aria-label'] === 'string' && props['aria-label']) ||
    (typeof props.title === 'string' && props.title) ||
    'Add item';
  const dataAttrs: Record<string, string> = {};
  for (const [k, v] of Object.entries(props)) {
    if (k.startsWith('data-') && typeof v === 'string') {
      dataAttrs[k] = v;
    }
  }
  return { onAdd: onClick, label, dataAttrs };
}

function ThemeModeBadgeIcon({ skinId }: { skinId: string }) {
  if (skinId === 'forest') return <Trees className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />;
  return <Sparkles className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />;
}

const PAN_COOLDOWN_MS = 460;

/**
 * The single canonical paginated Constellation Menu surface used across ATAX.
 *
 * Each constellation group occupies its own full-frame card page accessed by scrolling
 * the mouse wheel, swiping/dragging horizontally, clicking the left/right arrows, or
 * using keyboard arrows. Scrollbars are completely disabled so scroll input drives the
 * camera pan directly with multi-plane 2D-platformer parallax depth on both pan and zoom.
 */
export function ConstellationTileGrid<T extends { id: string } = { id: string }>({
  groups: explicitGroups,
  items = [],
  onReorder,
  renderTile,
  trailingSlot,
  gridClassName = '',
  role = 'region',
  ariaLabel = 'Constellation menu',
  canvasTitle,
  canvasSubtitle,
  headerActions,
  selectedItemId = null,
  constellationForItem,
  defaultMotif = 'cluster',
  showThemeSwitcher = true,
  compact = false,
  emptyText = 'No items in this constellation yet.',
  hoverHint = 'Double-click to open & edit',
  onAdd,
  addLabel,
  onItemEdit,
  footerSlot,
  canvasTestId,
  fullScreen = false,
  overlayTopOffsetPx,
}: ConstellationTileGridProps<T>) {
  const { themeId, mode, setThemeId } = useATAXTheme();
  const skin = useMemo(
    () => resolveConstellationThemeSkin(themeId, mode),
    [themeId, mode],
  );

  const [localSelectedId, setLocalSelectedId] = useState<string | null>(null);
  const [hoveredId, setHoveredId] = useState<string | null>(null);
  const [dragSourceId, setDragSourceId] = useState<string | null>(null);
  const [dragOverId, setDragOverId] = useState<string | null>(null);
  const [containerWidth, setContainerWidth] = useState<number>(1280);
  const [containerHeight, setContainerHeight] = useState<number>(760);
  const [backdropFailed, setBackdropFailed] = useState<boolean>(false);

  // Camera pan & zoom state
  const [activePageIndex, setActivePageIndex] = useState<number>(0);
  const [cameraZoom, setCameraZoom] = useState<number>(DEFAULT_CAMERA_ZOOM);
  const [dragOffsetPx, setDragOffsetPx] = useState<number>(0);
  const [isPointerDragging, setIsPointerDragging] = useState<boolean>(false);
  const [pointerOffset, setPointerOffset] = useState<CameraPointerOffset>({ x: 0, y: 0 });
  const [titleTransitioning, setTitleTransitioning] = useState<boolean>(false);

  const containerRef = useRef<HTMLDivElement | null>(null);
  const stageRef = useRef<HTMLDivElement | null>(null);
  const wheelAccumRef = useRef<number>(0);
  const lastPanAtRef = useRef<number>(0);
  const titleTimerRef = useRef<number | null>(null);
  const dragStartRef = useRef<{ pointerId: number; startX: number } | null>(null);
  const latestNavRef = useRef<{ activeIndex: number; totalPages: number }>({
    activeIndex: 0,
    totalPages: 0,
  });

  useEffect(() => {
    setBackdropFailed(false);
  }, [skin.skinId]);

  useEffect(() => {
    const el = stageRef.current || containerRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const measure = () => {
      const nextW = Math.max(760, Math.round(el.clientWidth || (typeof window !== 'undefined' ? window.innerWidth : 1280)));
      const nextH = Math.max(
        480,
        Math.round(
          fullScreen
            ? (typeof window !== 'undefined' ? window.innerHeight : el.clientHeight || 760)
            : (el.clientHeight || 700),
        ),
      );
      setContainerWidth(nextW);
      setContainerHeight(nextH);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    window.addEventListener('resize', measure);
    return () => {
      observer.disconnect();
      window.removeEventListener('resize', measure);
    };
  }, [fullScreen]);

  // Normalize either direct `groups` or legacy `items`+`renderTile` into one unified structure.
  const normalizedGroups = useMemo<ConstellationMenuGroup[]>(() => {
    if (explicitGroups) return explicitGroups;

    const trailingAdd = extractTrailingAddAction(trailingSlot);
    const map = new Map<string, ConstellationMenuGroup>();

    for (const item of items) {
      const descriptor = constellationForItem?.(item) ?? {
        id: 'default',
        label: ariaLabel,
        motif: defaultMotif,
      };
      const rendered = renderTile ? renderTile(item) : null;
      const props: ConstellationTileProps = React.isValidElement<ConstellationTileProps>(rendered)
        ? rendered.props
        : { id: item.id, body: rendered };

      const rawTitle = props.title || props.ariaLabel || item.id;
      const cleanTitle = rawTitle.replace(/\s+[—–-]\s+double-click.*$/i, '').trim();
      const extractedDesc = props.description || extractDescriptionFromBody(props.body, cleanTitle);
      const extractedIcon = props.icon || extractFirstIcon(props.body);

      let group = map.get(descriptor.id);
      if (!group) {
        group = {
          id: descriptor.id,
          label: descriptor.label,
          subtitle: descriptor.subtitle,
          description: descriptor.description,
          motif: descriptor.motif ?? defaultMotif,
          tone: descriptor.tone,
          items: [],
        };
        map.set(descriptor.id, group);
      }

      group.items.push({
        id: item.id,
        title: cleanTitle,
        shortLabel: props.shortLabel || shortConstellationLabel(cleanTitle, 15),
        subtitle: props.subtitle,
        description: extractedDesc || (props.ariaLabel && props.ariaLabel !== cleanTitle ? props.ariaLabel : undefined),
        meta: props.meta,
        icon: extractedIcon || <Brain className="w-6 h-6" aria-hidden="true" />,
        selected: props.selected,
        ariaLabel: props.ariaLabel || cleanTitle,
        dataAttributes: props.dataAttributes,
        onClick: props.onClick,
        onDoubleClick: props.onDoubleClick,
      });
    }

    const result = [...map.values()];
    if (result.length > 0 && (onAdd || trailingAdd?.onAdd)) {
      result[0].onAdd = onAdd || trailingAdd?.onAdd;
      result[0].addLabel = addLabel || trailingAdd?.label || 'Add item';
      result[0].addDataAttributes = trailingAdd?.dataAttrs;
    } else if (result.length === 0 && (onAdd || trailingAdd?.onAdd)) {
      result.push({
        id: 'empty-root',
        label: ariaLabel,
        motif: defaultMotif,
        tone: 'primary',
        items: [],
        onAdd: onAdd || trailingAdd?.onAdd,
        addLabel: addLabel || trailingAdd?.label || 'Add item',
        addDataAttributes: trailingAdd?.dataAttrs,
      });
    }
    return result;
  }, [
    explicitGroups,
    items,
    renderTile,
    trailingSlot,
    constellationForItem,
    ariaLabel,
    defaultMotif,
    onAdd,
    addLabel,
  ]);

  const allItemsById = useMemo(() => {
    const out = new Map<string, ConstellationMenuItem>();
    for (const g of normalizedGroups) {
      for (const item of g.items) out.set(item.id, item);
    }
    return out;
  }, [normalizedGroups]);

  const allOrderedIds = useMemo(
    () => normalizedGroups.flatMap((g) => g.items.map((item) => item.id)),
    [normalizedGroups],
  );

  const groupMetaById = useMemo(
    () => new Map(normalizedGroups.map((g) => [g.id, g])),
    [normalizedGroups],
  );

  const selectedId =
    selectedItemId ??
    [...allItemsById.values()].find((item) => item.selected)?.id ??
    localSelectedId;

  const paginatedLayout = useMemo(
    () =>
      computePaginatedConstellationLayout(
        normalizedGroups.map((g) => ({
          id: g.id,
          label: g.label,
          subtitle: g.subtitle,
          description: g.description,
          motif: g.motif,
          tone: g.tone,
          hasAddSlot: Boolean(g.onAdd),
          items: g.items.map((i) => ({ id: i.id, label: i.title })),
        })),
        {
          width: containerWidth,
          height: fullScreen ? containerHeight : undefined,
          compact,
          fullScreen,
        },
      ),
    [normalizedGroups, containerWidth, containerHeight, compact, fullScreen],
  );

  const nav = useMemo(
    () => computeNavigationState(activePageIndex, paginatedLayout.totalPages),
    [activePageIndex, paginatedLayout.totalPages],
  );

  useEffect(() => {
    latestNavRef.current = {
      activeIndex: nav.activeIndex,
      totalPages: nav.totalPages,
    };
  }, [nav.activeIndex, nav.totalPages]);

  // Keep active page index clamped if async data updates shrink group count.
  useEffect(() => {
    if (paginatedLayout.totalPages > 0 && activePageIndex >= paginatedLayout.totalPages) {
      setActivePageIndex(paginatedLayout.totalPages - 1);
    }
  }, [activePageIndex, paginatedLayout.totalPages]);

  const goToPage = useCallback(
    (nextIndex: number) => {
      const { totalPages } = latestNavRef.current;
      if (totalPages <= 0) return;
      const clamped = Math.max(0, Math.min(totalPages - 1, nextIndex));
      setHoveredId(null);
      setActivePageIndex((prev) => {
        if (prev === clamped) return prev;
        setTitleTransitioning(true);
        if (titleTimerRef.current !== null) {
          window.clearTimeout(titleTimerRef.current);
        }
        titleTimerRef.current = window.setTimeout(() => {
          setTitleTransitioning(false);
          titleTimerRef.current = null;
        }, 220);
        return clamped;
      });
    },
    [],
  );

  useEffect(() => {
    return () => {
      if (titleTimerRef.current !== null) {
        window.clearTimeout(titleTimerRef.current);
      }
    };
  }, []);

  // Non-passive wheel handler locks scrolling inside the menu so scrollbars never appear
  // and wheel motion strictly drives horizontal camera panning (Ctrl/Meta+wheel zooms).
  useEffect(() => {
    const stageEl = stageRef.current;
    if (!stageEl) return;

    const onWheel = (event: WheelEvent) => {
      // Pinch-to-zoom or Ctrl/Meta + mousewheel zooms in/out with parallax.
      if (event.ctrlKey || event.metaKey) {
        event.preventDefault();
        event.stopPropagation();
        const dir: 1 | -1 = event.deltaY < 0 ? 1 : -1;
        setCameraZoom((prev) => stepZoom(prev, dir, 0.12));
        return;
      }

      // Standard mouse wheel / trackpad scroll always swipes between constellation pages.
      if (latestNavRef.current.totalPages > 1) {
        event.preventDefault();
        event.stopPropagation();
      } else {
        // Still suppress scrollbars/accidental outer bounce inside the stage when single page.
        event.preventDefault();
        return;
      }

      const now = performance.now();
      if (now - lastPanAtRef.current < PAN_COOLDOWN_MS) {
        wheelAccumRef.current = 0;
        return;
      }

      const { step, remainder } = accumulateScrollPan(
        wheelAccumRef.current,
        event.deltaX,
        event.deltaY,
        42,
      );
      wheelAccumRef.current = remainder;

      if (step !== 0) {
        const nextIdx = latestNavRef.current.activeIndex + step;
        if (nextIdx >= 0 && nextIdx < latestNavRef.current.totalPages) {
          lastPanAtRef.current = now;
          goToPage(nextIdx);
        }
      }
    };

    stageEl.addEventListener('wheel', onWheel, { passive: false });
    return () => stageEl.removeEventListener('wheel', onWheel);
  }, [goToPage]);

  const handleReorderDrop = useCallback(
    (sourceId: string, targetId: string) => {
      if (!onReorder || !sourceId || sourceId === targetId) return;
      const fromIndex = allOrderedIds.indexOf(sourceId);
      const toIndex = allOrderedIds.indexOf(targetId);
      if (fromIndex === -1 || toIndex === -1) return;
      const next = [...allOrderedIds];
      const [moved] = next.splice(fromIndex, 1);
      next.splice(toIndex, 0, moved);
      onReorder(next);
    },
    [allOrderedIds, onReorder],
  );

  // Continuous camera coordinate in page units (includes live pointer drag offset).
  const dragFraction = paginatedLayout.pageWidth > 0 ? -dragOffsetPx / paginatedLayout.pageWidth : 0;
  const cameraPosition = Math.max(
    -0.24,
    Math.min(Math.max(0, paginatedLayout.totalPages - 1) + 0.24, nav.activeIndex + dragFraction),
  );

  const activePage = paginatedLayout.pages[nav.activeIndex] ?? null;
  const prevPage = nav.prevIndex !== null ? paginatedLayout.pages[nav.prevIndex] : null;
  const nextPage = nav.nextIndex !== null ? paginatedLayout.pages[nav.nextIndex] : null;

  // Locate hovered node only on the active page so tooltips never linger off-screen.
  const hoveredEntry = useMemo(() => {
    if (!hoveredId || !activePage) return null;
    const node = activePage.nodes.find((n) => n.id === hoveredId);
    if (!node) return null;
    const item = allItemsById.get(node.id);
    if (!item) return null;
    return { page: activePage, node, item };
  }, [hoveredId, activePage, allItemsById]);

  const backdropUrl = CONSTELLATION_BACKDROPS[skin.skinId];
  const { pageWidth, pageHeight } = paginatedLayout;
  const effectiveHeight = pageHeight;

  // Parallax transforms responding to BOTH horizontal camera pan AND zoom level + pointer tilt.
  const backdropTransform = computeParallaxLayerTransform(
    cameraPosition,
    cameraZoom,
    pageWidth,
    CAMERA_LAYER_DEPTHS.backdrop,
    pointerOffset,
  );
  const farStarsTransform = computeParallaxLayerTransform(
    cameraPosition,
    cameraZoom,
    pageWidth,
    CAMERA_LAYER_DEPTHS.farStars,
    pointerOffset,
  );
  const nebulaTransform = computeParallaxLayerTransform(
    cameraPosition,
    cameraZoom,
    pageWidth,
    CAMERA_LAYER_DEPTHS.nebulaClouds,
    pointerOffset,
  );
  const midStarsTransform = computeParallaxLayerTransform(
    cameraPosition,
    cameraZoom,
    pageWidth,
    CAMERA_LAYER_DEPTHS.midStars,
    pointerOffset,
  );
  const nearStarsTransform = computeParallaxLayerTransform(
    cameraPosition,
    cameraZoom,
    pageWidth,
    CAMERA_LAYER_DEPTHS.nearStars,
    pointerOffset,
  );

  const backdropOverscan = useMemo(
    () =>
      computeBackdropOverscan(
        paginatedLayout.totalPages,
        pageWidth,
        CAMERA_LAYER_DEPTHS.backdrop.pan,
      ),
    [paginatedLayout.totalPages, pageWidth],
  );

  const effectiveTopOffset = fullScreen ? (overlayTopOffsetPx ?? 108) : 16;

  const hoverPlacement = hoveredEntry
    ? (() => {
        const pt = computeZoomedNodeViewportPoint(
          hoveredEntry.node.x,
          hoveredEntry.node.y,
          pageWidth,
          effectiveHeight,
          cameraZoom,
          0.45,
        );
        const cardWidth = 384;
        const cardHeight = 168;
        const base = computeHoverCardPlacement(pt.x, pt.y, pageWidth, effectiveHeight, cardWidth, cardHeight);
        // Reserve the bottom for the active constellation title & optional floating footer,
        // and reserve the top for the overlaid navigation header when fullScreen.
        const minTopY = fullScreen ? effectiveTopOffset + 40 : 58;
        const maxBottomY = effectiveHeight - (footerSlot && fullScreen ? 172 : 124);
        if (base.topPx + cardHeight > maxBottomY) {
          return {
            leftPx: base.leftPx,
            topPx: Math.max(minTopY, Math.round(pt.y - cardHeight - 46)),
            anchor: 'above' as const,
          };
        }
        return {
          ...base,
          topPx: Math.max(minTopY, base.topPx),
        };
      })()
    : null;

  const zoomPercent = Math.round(cameraZoom * 100);
  const transitionClass = isPointerDragging ? 'atax-camera-pan atax-camera-pan--dragging' : 'atax-camera-pan';

  const handleStagePointerDown = (event: React.PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0 || paginatedLayout.totalPages <= 1) return;
    const target = event.target as HTMLElement | null;
    if (target?.closest('button, select, label, input, a, form, [role="tooltip"], [data-constellation-overlay]')) return;
    dragStartRef.current = { pointerId: event.pointerId, startX: event.clientX };
    setIsPointerDragging(true);
    setDragOffsetPx(0);
    event.currentTarget.setPointerCapture?.(event.pointerId);
  };

  const handleStagePointerMove = (event: React.PointerEvent<HTMLDivElement>) => {
    const rect = event.currentTarget.getBoundingClientRect();
    if (rect.width > 0 && rect.height > 0) {
      const nx = ((event.clientX - rect.left) / rect.width) * 2 - 1;
      const ny = ((event.clientY - rect.top) / rect.height) * 2 - 1;
      setPointerOffset({
        x: Math.max(-1, Math.min(1, nx)),
        y: Math.max(-1, Math.min(1, ny)),
      });
    }

    if (dragStartRef.current && dragStartRef.current.pointerId === event.pointerId) {
      const rawDx = event.clientX - dragStartRef.current.startX;
      // Add subtle rubber-band resistance at the outer ends of the constellation strip.
      const atStart = nav.activeIndex === 0 && rawDx > 0;
      const atEnd = nav.activeIndex === paginatedLayout.totalPages - 1 && rawDx < 0;
      setDragOffsetPx(atStart || atEnd ? rawDx * 0.28 : rawDx);
    }
  };

  const finishPointerDrag = (event: React.PointerEvent<HTMLDivElement>) => {
    if (!dragStartRef.current || dragStartRef.current.pointerId !== event.pointerId) return;
    const dx = event.clientX - dragStartRef.current.startX;
    dragStartRef.current = null;
    setIsPointerDragging(false);
    setDragOffsetPx(0);
    event.currentTarget.releasePointerCapture?.(event.pointerId);

    const threshold = Math.min(110, pageWidth * 0.12);
    if (dx <= -threshold && nav.hasNext) {
      goToPage(nav.activeIndex + 1);
    } else if (dx >= threshold && nav.hasPrev) {
      goToPage(nav.activeIndex - 1);
    }
  };

  const activePalette = activePage ? getTonePalette(skin, activePage.tone) : skin.primary;
  const activeGroupMeta = activePage ? groupMetaById.get(activePage.id) : undefined;
  const starAnimClass = (variant: 'soft' | 'sparkle' | 'pulse') =>
    variant === 'sparkle'
      ? 'atax-star-twinkle-sparkle'
      : variant === 'pulse'
        ? 'atax-star-twinkle-pulse'
        : 'atax-star-twinkle-soft';

  return (
    <div
      ref={containerRef}
      role={role}
      aria-label={ariaLabel}
      tabIndex={0}
      data-testid={canvasTestId}
      data-constellation-skin={skin.skinId}
      data-constellation-menu="true"
      data-constellation-fullscreen={fullScreen ? 'true' : 'false'}
      data-active-page={nav.activeIndex}
      data-total-pages={nav.totalPages}
      data-active-group={activePage?.id ?? ''}
      data-zoom={cameraZoom.toFixed(2)}
      className={`atax-constellation-no-scrollbar ${
        fullScreen
          ? 'fixed inset-0 z-0 h-dvh w-screen rounded-none border-0'
          : 'relative w-full rounded-lg border scroll-mt-24'
      } focus:outline-none focus-visible:ring-2 ${gridClassName}`}
      style={{
        borderColor: fullScreen ? 'transparent' : skin.frameBorder,
        background: skin.backdropFallbackCss,
        boxShadow: fullScreen
          ? undefined
          : mode === 'dark'
            ? '0 24px 64px rgba(2, 6, 18, 0.62), inset 0 1px 0 rgba(255,255,255,0.06)'
            : '0 10px 28px rgba(24, 34, 48, 0.10)',
      }}
      onKeyDown={(e) => {
        if (e.target instanceof HTMLInputElement || e.target instanceof HTMLSelectElement || e.target instanceof HTMLTextAreaElement) {
          return;
        }
        if (e.key === 'Escape') {
          setHoveredId(null);
        } else if (e.key === 'ArrowRight' && nav.hasNext) {
          e.preventDefault();
          goToPage(nav.activeIndex + 1);
        } else if (e.key === 'ArrowLeft' && nav.hasPrev) {
          e.preventDefault();
          goToPage(nav.activeIndex - 1);
        } else if (e.key === '+' || e.key === '=') {
          e.preventDefault();
          setCameraZoom((prev) => stepZoom(prev, 1));
        } else if (e.key === '-' || e.key === '_') {
          e.preventDefault();
          setCameraZoom((prev) => stepZoom(prev, -1));
        } else if (e.key === '0') {
          e.preventDefault();
          setCameraZoom(DEFAULT_CAMERA_ZOOM);
        }
      }}
    >
      {/* Scrollbar-Free Spatial Camera Stage (full-bleed edge-to-edge backdrop) */}
      <div
        ref={stageRef}
        data-testid="constellation-camera-stage"
        className={`atax-constellation-no-scrollbar relative z-10 w-full select-none ${
          paginatedLayout.totalPages > 1
            ? isPointerDragging
              ? 'cursor-grabbing'
              : 'cursor-grab'
            : 'cursor-default'
        }`}
        style={{ height: fullScreen ? '100dvh' : `${effectiveHeight}px`, touchAction: 'pan-y' }}
        onPointerDown={handleStagePointerDown}
        onPointerMove={handleStagePointerMove}
        onPointerUp={finishPointerDrag}
        onPointerCancel={finishPointerDrag}
        onPointerLeave={() => setPointerOffset({ x: 0, y: 0 })}
        onDoubleClick={(e) => {
          const target = e.target as HTMLElement | null;
          if (target?.closest('button, select, label, input, textarea, a, form, [role="tooltip"], [data-constellation-overlay]')) {
            return;
          }
          if (activeGroupMeta?.onAdd) {
            activeGroupMeta.onAdd();
          } else {
            setCameraZoom(DEFAULT_CAMERA_ZOOM);
          }
        }}
      >
        {/* Floating top overlay controls (canvas title + compact Zoom & Theme controls) */}
        <div
          data-constellation-overlay="true"
          className="pointer-events-none absolute inset-x-0 z-30 flex flex-wrap items-center justify-between gap-3 px-4 sm:px-6 pb-2"
          style={{ top: `${effectiveTopOffset}px` }}
        >
          <div className="pointer-events-auto min-w-0">
            {canvasTitle && (
              <h2
                className="font-display text-sm sm:text-base font-bold uppercase tracking-[0.12em] leading-tight"
                style={{
                  color: skin.primary.headerText,
                  textShadow: mode === 'dark' ? '0 1px 10px rgba(0,0,0,0.85)' : undefined,
                }}
              >
                {canvasTitle}
              </h2>
            )}
            {canvasSubtitle && (
              <p
                className="mt-0.5 text-xs leading-snug"
                style={{
                  color: skin.primary.subtitleText,
                  textShadow: mode === 'dark' ? '0 1px 8px rgba(0,0,0,0.85)' : undefined,
                }}
              >
                {canvasSubtitle}
              </p>
            )}
          </div>

          <div className="pointer-events-auto flex flex-wrap items-center gap-2 shrink-0">
            {headerActions}

            {/* Camera Zoom Controls */}
            <div
              className="inline-flex items-center rounded-md border backdrop-blur-md"
              role="group"
              aria-label="Constellation zoom controls"
              style={{
                borderColor: skin.frameBorder,
                backgroundColor: skin.primary.cardBg,
                color: skin.primary.headerText,
              }}
            >
              <button
                type="button"
                aria-label="Zoom out constellation"
                data-testid="constellation-zoom-out"
                disabled={cameraZoom <= MIN_CAMERA_ZOOM + 0.001}
                onClick={() => setCameraZoom((prev) => stepZoom(prev, -1))}
                className="flex h-7 w-7 cursor-pointer items-center justify-center rounded-l-md transition-opacity hover:bg-white/10 disabled:cursor-not-allowed disabled:opacity-35"
              >
                <Minus className="h-3.5 w-3.5" aria-hidden="true" />
              </button>
              <button
                type="button"
                aria-label={`Reset constellation zoom (${zoomPercent}%)`}
                data-testid="constellation-zoom-reset"
                title="Click to reset zoom to 100%"
                onClick={() => setCameraZoom(DEFAULT_CAMERA_ZOOM)}
                className="min-w-[46px] cursor-pointer px-1.5 font-mono text-[11px] tabular-nums transition-opacity hover:bg-white/10"
              >
                {zoomPercent}%
              </button>
              <button
                type="button"
                aria-label="Zoom in constellation"
                data-testid="constellation-zoom-in"
                disabled={cameraZoom >= MAX_CAMERA_ZOOM - 0.001}
                onClick={() => setCameraZoom((prev) => stepZoom(prev, 1))}
                className="flex h-7 w-7 cursor-pointer items-center justify-center rounded-r-md transition-opacity hover:bg-white/10 disabled:cursor-not-allowed disabled:opacity-35"
              >
                <Plus className="h-3.5 w-3.5" aria-hidden="true" />
              </button>
            </div>

            {showThemeSwitcher && (
              <label
                className="inline-flex h-7 items-center gap-1.5 rounded-md border px-2.5 text-[11px] font-mono backdrop-blur-md transition-colors"
                style={{
                  borderColor: skin.frameBorder,
                  backgroundColor: skin.primary.cardBg,
                  color: skin.primary.headerText,
                }}
              >
                <ThemeModeBadgeIcon skinId={skin.skinId} />
                <span className="sr-only">Constellation menu theme</span>
                <select
                  aria-label="Constellation menu theme"
                  data-testid="constellation-theme-select"
                  value={CONSTELLATION_THEME_OPTIONS.some((o) => o.themeId === themeId) ? themeId : 'aurelkeep'}
                  onChange={(e) => setThemeId(e.target.value)}
                  className="bg-transparent text-[11px] font-mono focus:outline-none cursor-pointer pr-1"
                  style={{ color: skin.primary.headerText }}
                >
                  {CONSTELLATION_THEME_OPTIONS.map((option) => (
                    <option
                      key={option.themeId}
                      value={option.themeId}
                      className="bg-[#0d1424] text-[#eef6ff]"
                    >
                      {option.label}
                    </option>
                  ))}
                </select>
              </label>
            )}
          </div>
        </div>

        {/* DEPTH LAYER 0: Continuous Shared Panoramic Parallax Backdrop */}
        <div
          aria-hidden="true"
          data-parallax-layer="backdrop"
          className={`pointer-events-none absolute inset-0 origin-center ${transitionClass}`}
          style={{ transform: backdropTransform.cssTransform }}
        >
          {!backdropFailed && backdropUrl && (
            <img
              src={backdropUrl}
              alt=""
              referrerPolicy="no-referrer"
              onError={() => setBackdropFailed(true)}
              className="absolute max-w-none select-none object-cover object-center transition-opacity duration-300"
              style={{
                left: `${backdropOverscan.leftPx}px`,
                top: `${backdropOverscan.topPx}px`,
                width: `${backdropOverscan.widthPx}px`,
                height: `${effectiveHeight + backdropOverscan.heightExtraPx}px`,
                opacity: mode === 'light' ? 0.24 : skin.skinId === 'forest' ? 0.90 : 0.94,
                filter:
                  mode === 'light'
                    ? 'saturate(0.75) brightness(1.42)'
                    : skin.skinId === 'forest'
                      ? 'brightness(0.84) contrast(1.06)'
                      : 'brightness(0.88) saturate(1.12) contrast(1.04)',
              }}
            />
          )}
        </div>

        {/* Evenly balanced contrast vignette scrim for a continuous sky across pages */}
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 z-[1]"
          style={{
            background:
              mode === 'light'
                ? 'radial-gradient(ellipse 92% 86% at 50% 48%, transparent 0%, rgba(255,255,255,0.22) 100%)'
                : skin.skinId === 'forest'
                  ? 'radial-gradient(ellipse 92% 86% at 50% 48%, rgba(8,14,8,0.16) 0%, rgba(5,9,5,0.68) 100%)'
                  : 'radial-gradient(ellipse 92% 86% at 50% 48%, rgba(6,12,26,0.14) 0%, rgba(2,5,14,0.64) 100%)',
          }}
        />

        {/* DEPTH LAYER 1: Individual Random-Seeded Far Twinkling Stars (HTML GPU-composited) */}
        <div
          aria-hidden="true"
          data-parallax-layer="far-stars"
          className={`pointer-events-none absolute inset-0 z-[2] origin-center ${transitionClass}`}
          style={{ transform: farStarsTransform.cssTransform }}
        >
          {paginatedLayout.farStars.map((star) => {
            const size = Math.max(2, Math.round(star.r * 2.2 * 10) / 10);
            return (
              <span
                key={star.id}
                data-star-layer="far"
                data-star-variant={star.animVariant}
                className={`${starAnimClass(star.animVariant)} absolute rounded-full`}
                style={
                  {
                    left: `${star.x}px`,
                    top: `${star.y}px`,
                    width: `${size}px`,
                    height: `${size}px`,
                    marginLeft: `${-size / 2}px`,
                    marginTop: `${-size / 2}px`,
                    backgroundColor: skin.ambientStarColor,
                    boxShadow:
                      star.tier === 'bright'
                        ? `0 0 ${size * 2.6}px ${skin.ambientStarColor}`
                        : `0 0 ${size * 1.4}px ${skin.ambientStarColor}aa`,
                    '--star-dur': `${star.twinkleDurationSec}s`,
                    '--star-delay': `${star.twinkleDelaySec}s`,
                    '--star-min-opacity': '0.08',
                    '--star-max-opacity': `${Math.min(1, Math.max(0.75, star.brightness * 1.25))}`,
                  } as React.CSSProperties
                }
              />
            );
          })}
        </div>

        {/* DEPTH LAYER 2: Breathing & Drifting Nebula Clouds */}
        <div
          aria-hidden="true"
          data-parallax-layer="nebula-clouds"
          className={`pointer-events-none absolute inset-0 z-[3] origin-center ${transitionClass}`}
          style={{ transform: nebulaTransform.cssTransform }}
        >
          {paginatedLayout.nebulaClouds.map((cloud) => {
            const palette = getTonePalette(skin, cloud.tone);
            return (
              <div
                key={cloud.id}
                className="atax-nebula-cloud absolute rounded-full"
                style={
                  {
                    left: `${cloud.x - cloud.rx}px`,
                    top: `${cloud.y - cloud.ry}px`,
                    width: `${cloud.rx * 2}px`,
                    height: `${cloud.ry * 2}px`,
                    background: `radial-gradient(ellipse at center, ${palette.glow} 0%, ${palette.stroke}22 42%, rgba(0,0,0,0) 72%)`,
                    '--nebula-base-opacity': `${mode === 'light' ? cloud.opacity * 0.52 : cloud.opacity * 0.92}`,
                    '--nebula-drift-dur': `${cloud.driftDurationSec}s`,
                    '--nebula-drift-delay': `${cloud.driftDelaySec}s`,
                    '--nebula-pulse-dur': `${cloud.pulseDurationSec}s`,
                    '--nebula-pulse-delay': `${cloud.pulseDelaySec}s`,
                  } as React.CSSProperties
                }
              />
            );
          })}
        </div>

        {/* DEPTH LAYER 3: Individual Mid Starfield with Luminous Halos & 4-Point Cross-Flares */}
        <div
          aria-hidden="true"
          data-parallax-layer="mid-stars"
          className={`pointer-events-none absolute inset-0 z-[4] origin-center ${transitionClass}`}
          style={{ transform: midStarsTransform.cssTransform }}
        >
          {paginatedLayout.midStars.map((star) => {
            const size = Math.max(2.5, Math.round(star.r * 2.4 * 10) / 10);
            const isForest = skin.skinId === 'forest';
            const flareLen = Math.round(size * 4.4);
            return (
              <span
                key={star.id}
                data-star-layer="mid"
                data-star-variant={star.animVariant}
                className={`${isForest ? 'atax-spore-drift' : starAnimClass(star.animVariant)} absolute flex items-center justify-center rounded-full`}
                style={
                  {
                    left: `${star.x}px`,
                    top: `${star.y}px`,
                    width: `${size}px`,
                    height: `${size}px`,
                    marginLeft: `${-size / 2}px`,
                    marginTop: `${-size / 2}px`,
                    backgroundColor: '#ffffff',
                    boxShadow: isForest
                      ? `0 0 ${size * 3.2}px ${skin.ambientStarColor}`
                      : `0 0 ${size * 2.8}px ${skin.ambientStarColor}, 0 0 ${size * 5}px ${skin.ambientStarColor}88`,
                    '--star-dur': `${star.twinkleDurationSec}s`,
                    '--star-delay': `${star.twinkleDelaySec}s`,
                    '--drift-dur': `${star.driftDurationSec}s`,
                    '--drift-delay': `${star.driftDelaySec}s`,
                    '--drift-x': `${star.driftAmpPx}px`,
                    '--star-min-opacity': isForest ? '0.14' : '0.08',
                    '--star-max-opacity': '1',
                  } as React.CSSProperties
                }
              >
                {!isForest && star.tier === 'bright' && (
                  <>
                    <span
                      className="absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 rounded-full"
                      style={{
                        width: '1px',
                        height: `${flareLen}px`,
                        background: `linear-gradient(180deg, transparent 0%, ${skin.ambientStarColor} 50%, transparent 100%)`,
                      }}
                    />
                    <span
                      className="absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 rounded-full"
                      style={{
                        width: `${flareLen}px`,
                        height: '1px',
                        background: `linear-gradient(90deg, transparent 0%, ${skin.ambientStarColor} 50%, transparent 100%)`,
                      }}
                    />
                  </>
                )}
              </span>
            );
          })}
        </div>

        {/* DEPTH LAYER 4: Near Foreground Glint Stars / Drifting Spores */}
        <div
          aria-hidden="true"
          data-parallax-layer="near-stars"
          className={`pointer-events-none absolute inset-0 z-[5] origin-center ${transitionClass}`}
          style={{ transform: nearStarsTransform.cssTransform }}
        >
          {paginatedLayout.nearStars.map((star) => {
            const size = Math.max(3.5, Math.round(star.r * 2.5 * 10) / 10);
            const isForest = skin.skinId === 'forest';
            const flareLen = Math.round(size * 5.2);
            return (
              <span
                key={star.id}
                data-star-layer="near"
                data-star-variant={star.animVariant}
                className={`${isForest ? 'atax-spore-drift' : starAnimClass(star.animVariant)} absolute flex items-center justify-center rounded-full`}
                style={
                  {
                    left: `${star.x}px`,
                    top: `${star.y}px`,
                    width: `${size}px`,
                    height: `${size}px`,
                    marginLeft: `${-size / 2}px`,
                    marginTop: `${-size / 2}px`,
                    backgroundColor: '#ffffff',
                    boxShadow: `0 0 ${size * 3.4}px ${skin.ambientStarColor}, 0 0 ${size * 6.5}px ${skin.ambientStarColor}99`,
                    '--star-dur': `${star.twinkleDurationSec}s`,
                    '--star-delay': `${star.twinkleDelaySec}s`,
                    '--drift-dur': `${star.driftDurationSec}s`,
                    '--drift-delay': `${star.driftDelaySec}s`,
                    '--drift-x': `${star.driftAmpPx}px`,
                    '--star-min-opacity': '0.1',
                    '--star-max-opacity': '1',
                  } as React.CSSProperties
                }
              >
                {!isForest && (
                  <>
                    <span
                      className="absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 rounded-full"
                      style={{
                        width: '1.2px',
                        height: `${flareLen}px`,
                        background: `linear-gradient(180deg, transparent 0%, #ffffff 50%, transparent 100%)`,
                      }}
                    />
                    <span
                      className="absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 rounded-full"
                      style={{
                        width: `${flareLen}px`,
                        height: '1.2px',
                        background: `linear-gradient(90deg, transparent 0%, #ffffff 50%, transparent 100%)`,
                      }}
                    />
                  </>
                )}
              </span>
            );
          })}
        </div>

        {/* Shooting Stars streaking across the sky (night-sky skins) */}
        {skin.skinId !== 'forest' && (
          <div className="pointer-events-none absolute inset-0 z-[6] overflow-hidden" aria-hidden="true">
            {paginatedLayout.shootingStars.map((shoot) => (
              <div
                key={shoot.id}
                className="atax-shooting-star absolute h-[1.5px] rounded-full"
                style={
                  {
                    left: `${shoot.startX}px`,
                    top: `${Math.min(effectiveHeight * 0.48, shoot.startY)}px`,
                    width: `${shoot.length}px`,
                    transformOrigin: 'right center',
                    background: `linear-gradient(90deg, rgba(255,255,255,0) 0%, ${skin.ambientStarColor} 78%, #ffffff 100%)`,
                    boxShadow: `0 0 10px ${skin.ambientStarColor}`,
                    '--shoot-angle': `${shoot.angleDeg}deg`,
                    '--shoot-dur': `${shoot.durationSec}s`,
                    '--shoot-delay': `${shoot.delaySec}s`,
                  } as React.CSSProperties
                }
              />
            ))}
          </div>
        )}

        {/* DEPTH LAYER 5: Paginated Constellation Card Track (one group strictly per frame) */}
        <div
          data-testid="constellation-camera-track"
          className={`relative z-10 flex h-full ${transitionClass}`}
          style={{
            width: `${Math.max(1, paginatedLayout.totalPages) * pageWidth}px`,
            transform: `translate3d(${Math.round(-cameraPosition * pageWidth * 10) / 10}px, 0, 0)`,
          }}
        >
          {paginatedLayout.pages.length === 0 ? (
            <div
              className="flex h-full shrink-0 items-center justify-center p-6"
              style={{ width: `${pageWidth}px` }}
            >
              <div
                className="max-w-sm rounded-lg border px-5 py-4 text-center backdrop-blur-md"
                style={{
                  backgroundColor: skin.primary.cardBg,
                  borderColor: skin.primary.cardBorder,
                  color: skin.primary.subtitleText,
                }}
              >
                <p className="text-xs leading-relaxed">{emptyText}</p>
              </div>
            </div>
          ) : (
            paginatedLayout.pages.map((page) => {
              const groupMeta = groupMetaById.get(page.id);
              const palette = getTonePalette(skin, page.tone);
              const isCurrentPage = page.index === nav.activeIndex;

              return (
                <section
                  key={page.id}
                  data-constellation-page={page.id}
                  data-constellation-page-index={page.index}
                  aria-label={page.label}
                  aria-hidden={!isCurrentPage}
                  className="relative h-full shrink-0 overflow-hidden"
                  style={{ width: `${pageWidth}px` }}
                >
                  {/* Per-page zoom container centered precisely on the constellation core */}
                  <div
                    className="atax-camera-pan relative h-full w-full"
                    style={{
                      transform: `scale(${cameraZoom})`,
                      transformOrigin: '50% 45%',
                    }}
                  >
                    {/* Atmospheric breathing halo & rotating astrolabe orbital rings */}
                    <svg
                      viewBox={`0 0 ${pageWidth} ${effectiveHeight}`}
                      className="pointer-events-none absolute inset-0 h-full w-full overflow-visible"
                      aria-hidden="true"
                    >
                      <GroupConstellationHalo
                        cx={page.cx}
                        cy={page.cy}
                        rx={page.rx}
                        ry={page.ry}
                        stroke={palette.stroke}
                        glow={palette.glow}
                        motif={page.motif}
                        skin={skin}
                        orbitalRings={page.orbitalRings}
                      />
                    </svg>

                    {/* Local constellation dust motes orbiting gently around this group */}
                    <div aria-hidden="true" className="pointer-events-none absolute inset-0 overflow-hidden">
                      {page.localDust.map((dust) => {
                        const dustSize = Math.max(2, Math.round(dust.r * 2 * 10) / 10);
                        return (
                          <span
                            key={dust.id}
                            className="atax-spore-drift absolute rounded-full"
                            style={
                              {
                                left: `${dust.x}px`,
                                top: `${dust.y}px`,
                                width: `${dustSize}px`,
                                height: `${dustSize}px`,
                                marginLeft: `${-dustSize / 2}px`,
                                marginTop: `${-dustSize / 2}px`,
                                backgroundColor: palette.stroke,
                                boxShadow: `0 0 ${dustSize * 3}px ${palette.glow}`,
                                '--drift-dur': `${dust.driftDurationSec}s`,
                                '--drift-delay': `${dust.driftDelaySec}s`,
                                '--drift-x': `${dust.driftAmpPx + 4}px`,
                                '--star-min-opacity': '0.12',
                                '--star-max-opacity': '0.88',
                              } as React.CSSProperties
                            }
                          />
                        );
                      })}
                    </div>

                    {/* Interactive Constellation Nodes with orbital float, wobble, glow throb & beacon pulse */}
                    {page.nodes.map((node) => {
                      const item = allItemsById.get(node.id);
                      if (!item) return null;
                      const isSelected = selectedId === item.id;
                      const isHovered = hoveredId === item.id;
                      const isDragOver = dragOverId === item.id;
                      const isDragging = dragSourceId === item.id;
                      const labelText = item.shortLabel || shortConstellationLabel(item.title, 15);
                      const isLeaf = skin.nodeShape === 'leaf';
                      const nodeSize = isLeaf ? (node.scale < 1 ? 56 : 64) : (node.scale < 1 ? 48 : 56);

                      return (
                        <div
                          key={item.id}
                          className="absolute z-20"
                          style={{
                            left: `${node.x}px`,
                            top: `${node.y}px`,
                            transform: 'translate(-50%, -50%)',
                          }}
                        >
                          <div
                            className={`atax-node-orbit relative flex flex-col items-center ${
                              isHovered || isSelected || isDragging ? 'atax-node-orbit--paused' : ''
                            }`}
                            style={
                              {
                                '--orbit-r': `${node.orbitRadiusPx}px`,
                                '--orbit-dur': `${node.orbitDurationSec}s`,
                                '--orbit-delay': `${node.orbitDelaySec}s`,
                              } as React.CSSProperties
                            }
                          >
                            {/* Outer dramatic breathing glow corona */}
                            <span
                              aria-hidden="true"
                              className="atax-node-glow-throb pointer-events-none absolute left-1/2 top-1/2 rounded-full"
                              style={
                                {
                                  width: `${nodeSize + 58}px`,
                                  height: `${nodeSize + 58}px`,
                                  marginLeft: `${-(nodeSize + 58) / 2}px`,
                                  marginTop: `${-(nodeSize + 58) / 2}px`,
                                  background: `radial-gradient(circle, ${palette.glow} 0%, ${palette.stroke}48 34%, ${palette.stroke}14 58%, rgba(0,0,0,0) 76%)`,
                                  '--glow-dur': `${node.glowDurationSec}s`,
                                  '--glow-delay': `${node.glowDelaySec}s`,
                                } as React.CSSProperties
                              }
                            />

                            {/* Inner high-energy throbbing core glow */}
                            <span
                              aria-hidden="true"
                              className="atax-node-core-throb pointer-events-none absolute left-1/2 top-1/2 rounded-full"
                              style={
                                {
                                  width: `${nodeSize + 18}px`,
                                  height: `${nodeSize + 18}px`,
                                  marginLeft: `${-(nodeSize + 18) / 2}px`,
                                  marginTop: `${-(nodeSize + 18) / 2}px`,
                                  boxShadow: `0 0 24px ${palette.glow}, inset 0 0 14px ${palette.stroke}55`,
                                  background: `radial-gradient(circle, ${palette.stroke}36 0%, transparent 72%)`,
                                  '--core-dur': `${Math.max(2.1, node.glowDurationSec * 0.72).toFixed(2)}s`,
                                  '--glow-delay': `${node.glowDelaySec}s`,
                                } as React.CSSProperties
                              }
                            />

                            {/* Expanding beacon light ring pulse */}
                            <span
                              aria-hidden="true"
                              className="atax-node-ring-pulse pointer-events-none absolute left-1/2 top-1/2 rounded-full border"
                              style={
                                {
                                  width: `${nodeSize + 14}px`,
                                  height: `${nodeSize + 14}px`,
                                  marginLeft: `${-(nodeSize + 14) / 2}px`,
                                  marginTop: `${-(nodeSize + 14) / 2}px`,
                                  borderColor: isSelected ? '#ffffff' : palette.stroke,
                                  boxShadow: `0 0 14px ${palette.glow}`,
                                  '--ring-dur': `${node.ringDurationSec}s`,
                                  '--ring-delay': `${node.ringDelaySec}s`,
                                } as React.CSSProperties
                              }
                            />

                            <button
                              type="button"
                              tabIndex={isCurrentPage ? 0 : -1}
                              draggable={Boolean(onReorder)}
                              aria-label={item.ariaLabel || item.title}
                              aria-pressed={isSelected}
                              data-constellation-node={item.id}
                              data-constellation-group={page.id}
                              {...item.dataAttributes}
                              onMouseEnter={() => setHoveredId(item.id)}
                              onMouseLeave={() =>
                                setHoveredId((prev) => (prev === item.id ? null : prev))
                              }
                              onFocus={() => setHoveredId(item.id)}
                              onBlur={() =>
                                setHoveredId((prev) => (prev === item.id ? null : prev))
                              }
                              onClick={(event) => {
                                setLocalSelectedId(item.id);
                                item.onClick?.(event);
                              }}
                              onDoubleClick={(event) => {
                                event.stopPropagation();
                                setLocalSelectedId(item.id);
                                if (item.onDoubleClick) item.onDoubleClick();
                                else onItemEdit?.(item);
                              }}
                              onKeyDown={(event) => {
                                if (event.key === 'Enter' && (isSelected || event.metaKey || event.ctrlKey)) {
                                  event.preventDefault();
                                  if (item.onDoubleClick) item.onDoubleClick();
                                  else onItemEdit?.(item);
                                }
                              }}
                              onDragStart={(event) => {
                                if (!onReorder) return;
                                setDragSourceId(item.id);
                                event.dataTransfer.effectAllowed = 'move';
                                event.dataTransfer.setData('text/plain', item.id);
                              }}
                              onDragOver={(event) => {
                                if (!onReorder || !dragSourceId || dragSourceId === item.id) return;
                                event.preventDefault();
                                setDragOverId(item.id);
                              }}
                              onDragLeave={() => {
                                setDragOverId((prev) => (prev === item.id ? null : prev));
                              }}
                              onDrop={(event) => {
                                if (!onReorder) return;
                                event.preventDefault();
                                const source = dragSourceId || event.dataTransfer.getData('text/plain');
                                handleReorderDrop(source, item.id);
                                setDragSourceId(null);
                                setDragOverId(null);
                              }}
                              onDragEnd={() => {
                                setDragSourceId(null);
                                setDragOverId(null);
                              }}
                              className={`group relative flex cursor-pointer items-center justify-center rounded-full bg-transparent focus:outline-none focus-visible:ring-2 ${
                                isDragging ? 'opacity-45' : 'opacity-100'
                              }`}
                              style={{
                                width: `${nodeSize}px`,
                                height: `${nodeSize}px`,
                                transform: isHovered || isSelected || isDragOver ? 'scale(1.16)' : 'scale(1)',
                                transition: 'transform 180ms cubic-bezier(0.16, 1, 0.3, 1), opacity 160ms ease',
                                boxShadow: isDragOver ? `0 0 0 2px ${palette.nodeBorder}` : undefined,
                              }}
                            >
                              <span
                                className={`atax-node-wobble pointer-events-none relative flex h-full w-full items-center justify-center ${
                                  isHovered || isSelected || isDragging ? 'atax-node-wobble--paused' : ''
                                }`}
                                style={
                                  {
                                    '--wobble-dur': `${node.wobbleDurationSec}s`,
                                    '--wobble-delay': `${node.wobbleDelaySec}s`,
                                  } as React.CSSProperties
                                }
                              >
                                <span
                                  data-constellation-node-spin={node.spinDirection}
                                  className={`${
                                    node.spinDirection === 'ccw'
                                      ? 'atax-node-slow-spin-ccw'
                                      : 'atax-node-slow-spin-cw'
                                  } pointer-events-none absolute inset-0 flex items-center justify-center`}
                                  style={
                                    {
                                      '--spin-dur': `${node.spinDurationSec}s`,
                                      '--spin-delay': `${node.spinDelaySec}s`,
                                    } as React.CSSProperties
                                  }
                                >
                                  <ConstellationNodeFrame
                                    shape={skin.nodeShape}
                                    palette={palette}
                                    leafVariant={node.leafVariant}
                                    leafColors={skin.leafColors}
                                    active={isSelected}
                                    hovered={isHovered}
                                    angleDeg={node.angleDeg}
                                  />
                                </span>
                                <span
                                  className="pointer-events-none relative z-10 flex items-center justify-center"
                                  style={{ color: item.badgeColor || palette.nodeIcon }}
                                >
                                  {item.icon}
                                </span>
                              </span>
                            </button>

                            <div
                              className="pointer-events-none absolute left-1/2 top-full mt-1 -translate-x-1/2 whitespace-nowrap px-1 text-center text-[11px] font-medium leading-tight"
                              style={{
                                color: palette.labelText,
                                textShadow:
                                  mode === 'dark'
                                    ? '0 1px 6px rgba(0,0,0,0.95), 0 0 12px rgba(0,0,0,0.82)'
                                    : '0 1px 2px rgba(255,255,255,0.9)',
                              }}
                            >
                              {labelText}
                            </div>
                          </div>
                        </div>
                      );
                    })}

                    {/* Empty page prompt when a group has no items yet */}
                    {page.nodes.length === 0 && (
                      <div className="pointer-events-none absolute inset-x-0 top-[44%] flex flex-col items-center gap-1 px-6 text-center">
                        <p
                          className="text-xs font-mono tracking-wide"
                          style={{ color: palette.subtitleText }}
                        >
                          {emptyText}
                        </p>
                        {groupMeta?.onAdd && (
                          <p
                            className="text-[11px] font-mono opacity-80"
                            style={{ color: palette.headerText }}
                          >
                            Double-click empty sky to add
                          </p>
                        )}
                      </div>
                    )}
                  </div>
                </section>
              );
            })
          )}
        </div>

        {/* Dynamic Left Navigation Arrow (only visible when a constellation exists to the left) */}
        {nav.hasPrev && prevPage && (
          <button
            type="button"
            data-testid="constellation-arrow-left"
            aria-label={`Previous constellation: ${prevPage.label}`}
            title={`Previous: ${prevPage.label}`}
            onClick={() => goToPage(nav.activeIndex - 1)}
            className="atax-arrow-beacon absolute left-4 top-[44%] z-30 flex h-11 w-11 cursor-pointer items-center justify-center rounded-full border backdrop-blur-md transition-transform duration-150 hover:scale-110 focus:outline-none focus-visible:ring-2"
            style={
              {
                '--arrow-nudge': '-4px',
                borderColor: activePalette.cardBorder,
                backgroundColor: activePalette.cardBg,
                color: activePalette.headerText,
                boxShadow:
                  mode === 'dark'
                    ? `0 8px 24px rgba(0,0,0,0.48), 0 0 18px ${activePalette.glow}`
                    : '0 6px 16px rgba(15,23,42,0.14)',
              } as React.CSSProperties
            }
          >
            <ChevronLeft className="h-5 w-5" aria-hidden="true" />
          </button>
        )}

        {/* Dynamic Right Navigation Arrow (only visible when a constellation exists to the right) */}
        {nav.hasNext && nextPage && (
          <button
            type="button"
            data-testid="constellation-arrow-right"
            aria-label={`Next constellation: ${nextPage.label}`}
            title={`Next: ${nextPage.label}`}
            onClick={() => goToPage(nav.activeIndex + 1)}
            className="atax-arrow-beacon absolute right-4 top-[44%] z-30 flex h-11 w-11 cursor-pointer items-center justify-center rounded-full border backdrop-blur-md transition-transform duration-150 hover:scale-110 focus:outline-none focus-visible:ring-2"
            style={
              {
                '--arrow-nudge': '4px',
                borderColor: activePalette.cardBorder,
                backgroundColor: activePalette.cardBg,
                color: activePalette.headerText,
                boxShadow:
                  mode === 'dark'
                    ? `0 8px 24px rgba(0,0,0,0.48), 0 0 18px ${activePalette.glow}`
                    : '0 6px 16px rgba(15,23,42,0.14)',
              } as React.CSSProperties
            }
          >
            <ChevronRight className="h-5 w-5" aria-hidden="true" />
          </button>
        )}

        {/* Active Constellation Bottom Title & Subtle Page Indicator Dots */}
        {activePage && (
          <div
            data-testid="constellation-active-section-title"
            data-constellation-group-header={activePage.id}
            data-constellation-overlay="true"
            aria-live="polite"
            className="atax-section-title-fade absolute left-1/2 z-20 flex w-full max-w-[560px] flex-col items-center px-4 text-center"
            style={{
              bottom: fullScreen && footerSlot ? '72px' : '24px',
              transform: `translate(-50%, ${titleTransitioning ? '10px' : '0px'})`,
              opacity: titleTransitioning ? 0 : 0.96,
            }}
          >
            <div
              className="pointer-events-none font-display text-lg sm:text-xl font-bold uppercase tracking-[0.2em] leading-tight"
              style={{
                color: activePalette.headerText,
                textShadow:
                  mode === 'dark'
                    ? `0 2px 16px rgba(0,0,0,0.92), 0 0 28px ${activePalette.glow}`
                    : '0 1px 4px rgba(255,255,255,0.92)',
              }}
            >
              {activePage.label}
              {!activePage.label.includes('(') && activePage.nodes.length > 0 && (
                <span className="ml-2 font-mono text-sm opacity-75">
                  ({activePage.nodes.length})
                </span>
              )}
            </div>
            {activePage.subtitle && (
              <div
                className="pointer-events-none mt-1 text-[11px] font-mono tracking-[0.12em] uppercase"
                style={{
                  color: activePalette.subtitleText,
                  textShadow: mode === 'dark' ? '0 1px 8px rgba(0,0,0,0.95)' : undefined,
                }}
              >
                {activePage.subtitle}
              </div>
            )}
            {activeGroupMeta?.onAdd && (
              <div
                className="pointer-events-none mt-1 text-[10px] font-mono tracking-[0.08em] opacity-70"
                style={{
                  color: activePalette.subtitleText,
                  textShadow: mode === 'dark' ? '0 1px 6px rgba(0,0,0,0.95)' : undefined,
                }}
              >
                Double-click empty sky to add
              </div>
            )}

            {/* Minimalist constellation page pips for direct jumps when browsing multiple groups */}
            {paginatedLayout.totalPages > 1 && (
              <div
                className="mt-3 flex items-center gap-2.5"
                role="tablist"
                aria-label="Constellation pages"
              >
                {paginatedLayout.pages.map((page) => {
                  const isActive = page.index === nav.activeIndex;
                  const pipPalette = getTonePalette(skin, page.tone);
                  return (
                    <button
                      key={`pip-${page.id}`}
                      type="button"
                      role="tab"
                      aria-selected={isActive}
                      aria-label={`View ${page.label}`}
                      data-testid={`constellation-pip-${page.id}`}
                      onClick={() => goToPage(page.index)}
                      className="cursor-pointer rounded-full transition-all duration-300 focus:outline-none focus-visible:ring-2"
                      style={{
                        width: isActive ? '24px' : '8px',
                        height: '8px',
                        backgroundColor: isActive ? pipPalette.stroke : skin.ambientStarColor,
                        opacity: isActive ? 0.95 : 0.34,
                        boxShadow: isActive ? `0 0 12px ${pipPalette.glow}` : undefined,
                      }}
                    />
                  );
                })}
              </div>
            )}
          </div>
        )}

        {/* Unscaled Floating Frosted-Glass Hover Details Card (clamped inside visible viewport) */}
        {hoveredEntry && hoverPlacement && (() => {
          const palette = getTonePalette(skin, hoveredEntry.page.tone);
          const { item } = hoveredEntry;
          return (
            <div
              role="tooltip"
              data-testid="constellation-hover-card"
              onMouseEnter={() => setHoveredId(item.id)}
              onMouseLeave={() => setHoveredId(null)}
              className="absolute z-40 w-[384px] max-w-[calc(100%-32px)] rounded-lg border px-4 py-3 backdrop-blur-md transition-opacity duration-150"
              style={{
                left: `${hoverPlacement.leftPx}px`,
                top: `${hoverPlacement.topPx}px`,
                backgroundColor: palette.cardBg,
                borderColor: palette.cardBorder,
                boxShadow:
                  mode === 'dark'
                    ? `0 16px 42px rgba(0,0,0,0.62), 0 0 24px ${palette.glow}`
                    : '0 10px 28px rgba(15, 23, 42, 0.14)',
              }}
            >
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <div
                    className="text-sm font-semibold leading-snug break-words"
                    style={{ color: palette.labelText }}
                  >
                    {item.title}
                  </div>
                  {(item.subtitle || item.statusLabel || hoveredEntry.page.label) && (
                    <div
                      className="mt-0.5 flex flex-wrap items-center gap-x-1.5 text-[11px] font-mono"
                      style={{ color: palette.subtitleText }}
                    >
                      <span>{item.subtitle || hoveredEntry.page.label}</span>
                      {item.statusLabel && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span>{item.statusLabel}</span>
                        </>
                      )}
                    </div>
                  )}
                </div>
                {(item.onDoubleClick || onItemEdit) && (
                  <button
                    type="button"
                    aria-label={`Edit ${item.title}`}
                    onClick={(event) => {
                      event.stopPropagation();
                      if (item.onDoubleClick) item.onDoubleClick();
                      else onItemEdit?.(item);
                    }}
                    className="shrink-0 rounded-md border p-1.5 transition-colors cursor-pointer hover:brightness-110"
                    style={{
                      borderColor: palette.addBorder,
                      color: palette.headerText,
                      backgroundColor: palette.addBg,
                    }}
                  >
                    <Pencil className="h-3.5 w-3.5" aria-hidden="true" />
                  </button>
                )}
              </div>

              {item.description && (
                <p
                  className="mt-2 text-xs leading-relaxed"
                  style={{ color: palette.labelText, opacity: 0.9 }}
                >
                  {item.description}
                </p>
              )}

              {item.detailBody && <div className="mt-2.5">{item.detailBody}</div>}

              <div
                className="mt-2.5 flex items-center justify-between gap-3 text-[10px] font-mono whitespace-nowrap"
                style={{ color: palette.subtitleText }}
              >
                <span className="truncate">{item.meta || hoveredEntry.page.label}</span>
                <span className="shrink-0">{hoverHint}</span>
              </div>
            </div>
          );
        })()}
      </div>

      {/* Optional contextual footer (floated as glass overlay in fullScreen mode) */}
      {footerSlot && (
        <div
          data-constellation-overlay="true"
          className={
            fullScreen
              ? 'fixed inset-x-4 sm:inset-x-auto sm:left-1/2 sm:-translate-x-1/2 bottom-3 z-30 max-w-[calc(100vw-32px)] rounded-md border px-4 py-2 backdrop-blur-md shadow-2xl'
              : 'relative z-20 border-t px-5 py-2.5 backdrop-blur-md'
          }
          style={{
            borderColor: skin.frameBorder,
            backgroundColor: skin.primary.cardBg,
          }}
        >
          {footerSlot}
        </div>
      )}
    </div>
  );
}
