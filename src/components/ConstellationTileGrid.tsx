import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Brain,
  ChevronLeft,
  ChevronRight,
  Pencil,
  X,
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
  clampContextMenuPosition,
  computeBackdropOverscan,
  computeFocusPanToCenterNode,
  computeFocusPanToLeftNode,
  computeNavigationState,
  computePaginatedConstellationLayout,
  computeParallaxLayerTransform,
  computeZoomedNodeViewportPoint,
  cycleNodeIndex,
  findNodeIdsInSelectionRect,
  normalizeSelectionRect,
  shouldIgnoreConstellationWheel,
  stepZoom,
  toggleMultiSelection,
  type CameraFocusPan,
  type CameraPointerOffset,
  type SelectionRect,
} from '../utils/constellationCamera';
import {
  resolveConstellationThemeSkin,
  type ConstellationTonePalette,
} from '../utils/constellationThemes';
import {
  LAYER_ATTR,
  LAYER_KIND_ATTR,
  findOwningLayer,
  isEventOwnedByLayer,
} from '../utils/uiLayerIsolation';
import {
  CONSTELLATION_BACKDROPS,
  ConstellationNodeFrame,
  GroupConstellationHalo,
} from './ConstellationArtwork';
import { BaseTransparentWidget } from './ui/BaseTransparentWidget';
import { LayerIsolationBoundary } from './ui/LayerIsolationBoundary';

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
  /** Rich interactive content rendered inside the right-side overlay details window on double-click. */
  overlayContent?: React.ReactNode;
  /** Optional subtitle shown at top of the double-click overlay details window. */
  overlaySubtitle?: string;
  /** Optional custom width class for the double-click overlay details window. */
  overlayWidthClass?: string;
  /** When true, overlay body fills edge-to-edge without outer scroll padding (for embedded canvas/chat layouts). */
  overlayFlush?: boolean;
  /** When true, double-click skips the built-in overlay window and calls only onDoubleClick. */
  suppressDetailOverlay?: boolean;
  /** Optional parent item id in the same page to render a subtle constellation connector line. */
  parentId?: string;
  /** When true, exposes a subtle edge handle allowing users to drag out a connected child node. */
  allowSpawnChild?: boolean;
  /** Accessible tooltip/label for the spawn child handle. */
  spawnChildLabel?: string;
  /** Invoked when the user drags out from this node's spawn handle and releases on empty sky. */
  onSpawnChild?: (clientPoint: { x: number; y: number }) => void;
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

export interface ConstellationContextMenuItem {
  id: string;
  label: string;
  icon?: React.ReactNode;
  disabled?: boolean;
  danger?: boolean;
  onSelect: () => void;
}

export interface ConstellationContextMenuContext {
  targetItem: ConstellationMenuItem | null;
  selectedItems: ConstellationMenuItem[];
  selectedIds: string[];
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
  /** Transparent notification-style widgets floated over the constellation canvas. */
  floatingNotices?: React.ReactNode;
  selectedItemId?: string | null;
  onSelectItem?: (itemId: string | null) => void;
  /** Multi-selected node IDs (controlled). When omitted, internal state tracks Cmd/Ctrl+click and marquee drag selection. */
  selectedItemIds?: string[];
  onSelectedItemIdsChange?: (itemIds: string[]) => void;
  /** Enable Cmd/Ctrl+click multi-select in this constellation (default true). */
  enableMultiSelect?: boolean;
  /** Enable marquee drag-select on empty canvas (plain drag on single-page, Shift+drag on multi-page). Default true. */
  enableMarqueeSelect?: boolean;
  /** Provide contextual right-click actions for selected nodes or empty canvas. */
  getContextMenuItems?: (ctx: ConstellationContextMenuContext) => ConstellationContextMenuItem[];
  activeDetailItemId?: string | null;
  onDetailItemChange?: (itemId: string | null) => void;
  renderDetailOverlay?: (item: ConstellationMenuItem, close: () => void) => React.ReactNode;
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
  /** Render transparently over the persistent root Constellation UI starry sky backdrop. */
  useShellBackdrop?: boolean;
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

/**
 * The single canonical paginated Constellation Menu surface used across ATAX.
 *
 * Each constellation group occupies its own full-frame card page accessed by clicking
 * the visible left/right arrows, swiping/dragging horizontally, or using keyboard arrows.
 * Mouse scroll / trackpad vertical scroll zooms the constellation camera in and out
 * with multi-plane 2D-platformer parallax depth.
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
  floatingNotices,
  selectedItemId,
  onSelectItem,
  selectedItemIds,
  onSelectedItemIdsChange,
  enableMultiSelect = true,
  enableMarqueeSelect = true,
  getContextMenuItems,
  activeDetailItemId,
  onDetailItemChange,
  renderDetailOverlay,
  constellationForItem,
  defaultMotif = 'cluster',
  showThemeSwitcher: _showThemeSwitcher = false,
  compact = false,
  emptyText = 'No items in this constellation yet.',
  hoverHint = 'Click to center · Double-click for details',
  onAdd,
  addLabel,
  onItemEdit,
  footerSlot,
  canvasTestId,
  fullScreen = false,
  useShellBackdrop = fullScreen,
  overlayTopOffsetPx,
}: ConstellationTileGridProps<T>) {
  const { themeId, mode } = useATAXTheme();
  const skin = useMemo(
    () => resolveConstellationThemeSkin(themeId, mode),
    [themeId, mode],
  );

  const [localSelectedId, setLocalSelectedId] = useState<string | null>(null);
  const [localSelectedIds, setLocalSelectedIds] = useState<string[]>([]);
  const [localDetailId, setLocalDetailId] = useState<string | null>(null);
  const [focusPan, setFocusPan] = useState<CameraFocusPan>({ x: 0, y: 0 });
  const [hoveredId, setHoveredId] = useState<string | null>(null);
  const [dragSourceId, setDragSourceId] = useState<string | null>(null);
  const [dragOverId, setDragOverId] = useState<string | null>(null);
  const [marqueeRect, setMarqueeRect] = useState<SelectionRect | null>(null);
  const [contextMenu, setContextMenu] = useState<{
    x: number;
    y: number;
    items: ConstellationContextMenuItem[];
  } | null>(null);
  const [spawnDrag, setSpawnDrag] = useState<{
    sourceId: string;
    startX: number;
    startY: number;
    currentX: number;
    currentY: number;
    onSpawnChild?: (clientPoint: { x: number; y: number }) => void;
  } | null>(null);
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
  const titleTimerRef = useRef<number | null>(null);
  const dragStartRef = useRef<{
    pointerId: number;
    mode: 'pan' | 'marquee' | 'click';
    startX: number;
    startY: number;
    stageStartX: number;
    stageStartY: number;
    additive: boolean;
    moved: boolean;
  } | null>(null);
  const latestNavRef = useRef<{ activeIndex: number; totalPages: number }>({
    activeIndex: 0,
    totalPages: 0,
  });

  const spawnDragRef = useRef<typeof spawnDrag>(null);
  spawnDragRef.current = spawnDrag;
  const isSpawnDragging = Boolean(spawnDrag);

  useEffect(() => {
    if (!isSpawnDragging) return;
    const onMove = (e: PointerEvent) => {
      setSpawnDrag((prev) => (prev ? { ...prev, currentX: e.clientX, currentY: e.clientY } : null));
    };
    const onUp = (e: PointerEvent) => {
      const active = spawnDragRef.current;
      setSpawnDrag(null);
      if (!active) return;
      const dist = Math.hypot(e.clientX - active.startX, e.clientY - active.startY);
      if (dist >= 36 && active.onSpawnChild) {
        active.onSpawnChild({ x: e.clientX, y: e.clientY });
      }
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp, { once: true });
    window.addEventListener('pointercancel', onUp, { once: true });
    return () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
    };
  }, [isSpawnDragging]);

  useEffect(() => {
    setBackdropFailed(false);
  }, [skin.skinId]);

  useEffect(() => {
    const el = stageRef.current || containerRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    let prevIsMobile = (typeof window !== 'undefined' ? window.innerWidth : 1280) < 640;
    const measure = () => {
      const visualH =
        typeof window !== 'undefined' && window.visualViewport
          ? window.visualViewport.height
          : undefined;
      const rawW = el.clientWidth || (typeof window !== 'undefined' ? window.innerWidth : 1280);
      const rawH = fullScreen
        ? (visualH ?? (typeof window !== 'undefined' ? window.innerHeight : el.clientHeight || 760))
        : (el.clientHeight || 700);
      const nextW = Math.max(280, Math.round(rawW));
      const nextH = Math.max(320, Math.round(rawH));
      const nextIsMobile = nextW < 640;
      if (nextIsMobile !== prevIsMobile) {
        prevIsMobile = nextIsMobile;
        setFocusPan({ x: 0, y: 0 });
      }
      setContainerWidth(nextW);
      setContainerHeight(nextH);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    window.addEventListener('resize', measure);
    window.addEventListener('orientationchange', measure);
    window.visualViewport?.addEventListener('resize', measure);
    return () => {
      observer.disconnect();
      window.removeEventListener('resize', measure);
      window.removeEventListener('orientationchange', measure);
      window.visualViewport?.removeEventListener('resize', measure);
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

  const activeSelectedIds = useMemo<string[]>(() => {
    if (selectedItemIds !== undefined) {
      return selectedItemIds;
    }
    if (selectedItemId !== undefined) {
      if (selectedItemId === null) return localSelectedIds.length > 0 ? [] : localSelectedIds;
      if (localSelectedIds.includes(selectedItemId)) return localSelectedIds;
      return [selectedItemId];
    }
    return localSelectedIds;
  }, [selectedItemIds, selectedItemId, localSelectedIds]);

  const selectedId =
    selectedItemId !== undefined
      ? selectedItemId
      : activeSelectedIds.length > 0
        ? activeSelectedIds[activeSelectedIds.length - 1]
        : localSelectedId;

  const detailItemId = activeDetailItemId !== undefined ? activeDetailItemId : localDetailId;

  const setMultiSelection = useCallback(
    (nextIds: string[]) => {
      const unique = Array.from(new Set(nextIds.filter(Boolean)));
      setLocalSelectedIds(unique);
      onSelectedItemIdsChange?.(unique);
      const primary = unique.length > 0 ? unique[unique.length - 1] : null;
      setLocalSelectedId(primary);
      onSelectItem?.(primary);
    },
    [onSelectItem, onSelectedItemIdsChange],
  );

  const setSelection = useCallback(
    (nextId: string | null) => {
      const nextIds = nextId ? [nextId] : [];
      setLocalSelectedIds(nextIds);
      onSelectedItemIdsChange?.(nextIds);
      setLocalSelectedId(nextId);
      onSelectItem?.(nextId);
    },
    [onSelectItem, onSelectedItemIdsChange],
  );

  const setDetailTarget = useCallback(
    (nextId: string | null) => {
      setLocalDetailId(nextId);
      onDetailItemChange?.(nextId);
    },
    [onDetailItemChange],
  );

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
      setContextMenu(null);
      setMarqueeRect(null);
      setFocusPan({ x: 0, y: 0 });
      setDetailTarget(null);
      setSelection(null);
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
    [setDetailTarget, setSelection],
  );

  useEffect(() => {
    return () => {
      if (titleTimerRef.current !== null) {
        window.clearTimeout(titleTimerRef.current);
      }
    };
  }, []);

  // Dismiss context menu on outside click/pointerdown or window blur/resize.
  useEffect(() => {
    if (!contextMenu) return;
    const closeMenu = () => setContextMenu(null);
    const onGlobalPointerDown = (event: PointerEvent) => {
      const target = event.target as HTMLElement | null;
      if (target?.closest('[data-constellation-context-menu="true"]')) return;
      closeMenu();
    };
    window.addEventListener('pointerdown', onGlobalPointerDown, true);
    window.addEventListener('resize', closeMenu);
    window.addEventListener('blur', closeMenu);
    return () => {
      window.removeEventListener('pointerdown', onGlobalPointerDown, true);
      window.removeEventListener('resize', closeMenu);
      window.removeEventListener('blur', closeMenu);
    };
  }, [contextMenu]);

  // Non-passive wheel handler locks scrolling inside the menu so scrollbars never appear
  // and mouse wheel / trackpad vertical scroll zooms the constellation camera in and out.
  useEffect(() => {
    const stageEl = stageRef.current;
    if (!stageEl) return;

    const onWheel = (event: WheelEvent) => {
      if (!isEventOwnedByLayer(event.target, stageEl)) {
        return;
      }
      if (shouldIgnoreConstellationWheel(event.target, stageEl)) {
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      setContextMenu(null);
      if (Math.abs(event.deltaY) < 0.5) return;
      const dir: 1 | -1 = event.deltaY < 0 ? 1 : -1;
      setCameraZoom((prev) => stepZoom(prev, dir, 0.12));
    };

    stageEl.addEventListener('wheel', onWheel, { passive: false });
    return () => stageEl.removeEventListener('wheel', onWheel);
  }, []);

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

  const { pageWidth, pageHeight } = paginatedLayout;
  const effectiveHeight = pageHeight;

  const focusNodeCenter = useCallback(
    (node: { x: number; y: number }, zoomLevel = cameraZoom) => {
      setFocusPan(computeFocusPanToCenterNode(node, pageWidth, effectiveHeight, zoomLevel));
    },
    [cameraZoom, pageWidth, effectiveHeight],
  );

  const focusNodeLeft = useCallback(
    (node: { x: number; y: number }, zoomLevel = cameraZoom) => {
      setFocusPan(
        computeFocusPanToLeftNode(node, pageWidth, effectiveHeight, zoomLevel, {
          leftRatio: pageWidth >= 1024 ? 0.19 : 0.17,
          minLeftPx: 120,
          maxLeftPx: 260,
          targetYRatio: 0.5,
        }),
      );
    },
    [cameraZoom, pageWidth, effectiveHeight],
  );

  const clearSelectionAndOverlay = useCallback(() => {
    setHoveredId(null);
    setContextMenu(null);
    setMarqueeRect(null);
    setDetailTarget(null);
    setSelection(null);
    setFocusPan({ x: 0, y: 0 });
    containerRef.current?.focus({ preventScroll: true });
  }, [setDetailTarget, setSelection]);

  // Keep focus pan synchronized when selected/detail node or zoom changes.
  useEffect(() => {
    if (!activePage) return;
    if (detailItemId) {
      const node = activePage.nodes.find((n) => n.id === detailItemId);
      if (node) {
        focusNodeLeft(node, cameraZoom);
      }
      return;
    }
    if (activeSelectedIds.length > 1) {
      return;
    }
    if (selectedId) {
      const node = activePage.nodes.find((n) => n.id === selectedId);
      if (node) {
        focusNodeCenter(node, cameraZoom);
      }
      return;
    }
    setFocusPan({ x: 0, y: 0 });
  }, [activePage, activeSelectedIds.length, detailItemId, selectedId, cameraZoom, focusNodeCenter, focusNodeLeft]);

  // Locate hovered node only on the active page so tooltips never linger off-screen.
  const hoveredEntry = useMemo(() => {
    if (!hoveredId || !activePage || detailItemId) return null;
    const node = activePage.nodes.find((n) => n.id === hoveredId);
    if (!node) return null;
    const item = allItemsById.get(node.id);
    if (!item) return null;
    return { page: activePage, node, item };
  }, [hoveredId, activePage, allItemsById, detailItemId]);

  const activeDetailEntry = useMemo(() => {
    if (!detailItemId || !activePage) return null;
    const node = activePage.nodes.find((n) => n.id === detailItemId);
    const item = allItemsById.get(detailItemId);
    if (!item) return null;
    return { page: activePage, node: node ?? null, item };
  }, [detailItemId, activePage, allItemsById]);

  const backdropUrl = CONSTELLATION_BACKDROPS[skin.skinId];

  // Combine horizontal camera pan + subtle parallax shift from focusPan.
  const effectivePointerOffset = useMemo<CameraPointerOffset>(() => ({
    x: Math.max(-1, Math.min(1, pointerOffset.x - (focusPan.x / Math.max(400, pageWidth)) * 0.55)),
    y: Math.max(-1, Math.min(1, pointerOffset.y - (focusPan.y / Math.max(320, effectiveHeight)) * 0.45)),
  }), [pointerOffset, focusPan, pageWidth, effectiveHeight]);

  // Parallax transforms responding to BOTH horizontal camera pan AND zoom level + pointer tilt.
  const backdropTransform = computeParallaxLayerTransform(
    cameraPosition,
    cameraZoom,
    pageWidth,
    CAMERA_LAYER_DEPTHS.backdrop,
    effectivePointerOffset,
  );
  const farStarsTransform = computeParallaxLayerTransform(
    cameraPosition,
    cameraZoom,
    pageWidth,
    CAMERA_LAYER_DEPTHS.farStars,
    effectivePointerOffset,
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
        const base = computeHoverCardPlacement(
          pt.x + focusPan.x,
          pt.y + focusPan.y,
          pageWidth,
          effectiveHeight,
          cardWidth,
          cardHeight,
        );
        const minTopY = fullScreen ? effectiveTopOffset + 40 : 58;
        const maxBottomY = effectiveHeight - (footerSlot && fullScreen ? 172 : 124);
        if (base.topPx + cardHeight > maxBottomY) {
          return {
            leftPx: base.leftPx,
            topPx: Math.max(minTopY, Math.round(pt.y + focusPan.y - cardHeight - 46)),
            anchor: 'above' as const,
          };
        }
        return {
          ...base,
          topPx: Math.max(minTopY, base.topPx),
        };
      })()
    : null;

  const transitionClass = isPointerDragging ? 'atax-camera-pan atax-camera-pan--dragging' : 'atax-camera-pan';

  const handleStagePointerDown = (event: React.PointerEvent<HTMLDivElement>) => {
    if (!isEventOwnedByLayer(event.target, stageRef.current)) return;
    if (event.button !== 0) return;
    const target = event.target as HTMLElement | null;
    if (target?.closest('button, select, label, input, textarea, a, form, [role="tooltip"], [role="dialog"], [role="menu"], [data-constellation-overlay], [data-constellation-detail-overlay], [data-constellation-context-menu]')) {
      return;
    }
    setContextMenu(null);
    const rect = event.currentTarget.getBoundingClientRect();
    const stageStartX = event.clientX - rect.left;
    const stageStartY = event.clientY - rect.top;
    const additive = event.shiftKey || event.metaKey || event.ctrlKey;
    const shouldMarquee =
      enableMultiSelect &&
      enableMarqueeSelect &&
      (paginatedLayout.totalPages <= 1 || event.shiftKey);
    const mode: 'pan' | 'marquee' | 'click' = shouldMarquee
      ? 'marquee'
      : paginatedLayout.totalPages > 1
        ? 'pan'
        : 'click';

    dragStartRef.current = {
      pointerId: event.pointerId,
      mode,
      startX: event.clientX,
      startY: event.clientY,
      stageStartX,
      stageStartY,
      additive,
      moved: false,
    };
    if (mode === 'pan') {
      setIsPointerDragging(true);
      setDragOffsetPx(0);
    }
    event.currentTarget.setPointerCapture?.(event.pointerId);
  };

  const handleStagePointerMove = (event: React.PointerEvent<HTMLDivElement>) => {
    const activeDrag =
      dragStartRef.current && dragStartRef.current.pointerId === event.pointerId
        ? dragStartRef.current
        : null;

    // Categorical layer isolation: never update outer parallax or hover state
    // when the pointer moves inside a nested overlay, dialog, menu, or constellation.
    if (!activeDrag && !isEventOwnedByLayer(event.target, stageRef.current)) {
      return;
    }

    const rect = event.currentTarget.getBoundingClientRect();
    if (rect.width > 0 && rect.height > 0) {
      const nx = ((event.clientX - rect.left) / rect.width) * 2 - 1;
      const ny = ((event.clientY - rect.top) / rect.height) * 2 - 1;
      setPointerOffset({
        x: Math.max(-1, Math.min(1, nx)),
        y: Math.max(-1, Math.min(1, ny)),
      });
    }

    if (!activeDrag) return;

    const rawDx = event.clientX - activeDrag.startX;
    const rawDy = event.clientY - activeDrag.startY;
    if (Math.hypot(rawDx, rawDy) > 6) {
      activeDrag.moved = true;
    }

    if (activeDrag.mode === 'marquee' && activeDrag.moved) {
      const currentX = event.clientX - rect.left;
      const currentY = event.clientY - rect.top;
      setMarqueeRect(
        normalizeSelectionRect(
          { x: activeDrag.stageStartX, y: activeDrag.stageStartY },
          { x: currentX, y: currentY },
        ),
      );
      return;
    }

    if (activeDrag.mode === 'pan') {
      const atStart = nav.activeIndex === 0 && rawDx > 0;
      const atEnd = nav.activeIndex === paginatedLayout.totalPages - 1 && rawDx < 0;
      setDragOffsetPx(atStart || atEnd ? rawDx * 0.28 : rawDx);
    }
  };

  const finishPointerDrag = (event: React.PointerEvent<HTMLDivElement>) => {
    if (!dragStartRef.current || dragStartRef.current.pointerId !== event.pointerId) return;
    const drag = dragStartRef.current;
    const dx = event.clientX - drag.startX;
    const rect = event.currentTarget.getBoundingClientRect();
    dragStartRef.current = null;
    setIsPointerDragging(false);
    setDragOffsetPx(0);
    event.currentTarget.releasePointerCapture?.(event.pointerId);

    if (drag.mode === 'marquee' && drag.moved && activePage) {
      const currentX = event.clientX - rect.left;
      const currentY = event.clientY - rect.top;
      const selectionRect = normalizeSelectionRect(
        { x: drag.stageStartX, y: drag.stageStartY },
        { x: currentX, y: currentY },
      );
      const viewportNodes = activePage.nodes.map((node) => {
        const pt = computeZoomedNodeViewportPoint(
          node.x,
          node.y,
          pageWidth,
          effectiveHeight,
          cameraZoom,
          0.45,
        );
        return {
          id: node.id,
          x: pt.x + focusPan.x,
          y: pt.y + focusPan.y,
          radiusPx: 34 * cameraZoom,
        };
      });
      const hitIds = findNodeIdsInSelectionRect(viewportNodes, selectionRect);
      setMarqueeRect(null);
      if (drag.additive) {
        setMultiSelection([...activeSelectedIds, ...hitIds]);
      } else {
        setMultiSelection(hitIds);
      }
      containerRef.current?.focus({ preventScroll: true });
      return;
    }

    setMarqueeRect(null);

    if (!drag.moved) {
      // Clean click on empty canvas space deselects current item(s) & closes detail overlay.
      clearSelectionAndOverlay();
      return;
    }

    if (drag.mode === 'pan' && paginatedLayout.totalPages > 1) {
      const threshold = Math.min(110, pageWidth * 0.12);
      if (dx <= -threshold && nav.hasNext) {
        goToPage(nav.activeIndex + 1);
      } else if (dx >= threshold && nav.hasPrev) {
        goToPage(nav.activeIndex - 1);
      }
    }
  };

  const openContextMenuAt = useCallback(
    (clientX: number, clientY: number, targetItem: ConstellationMenuItem | null) => {
      if (!getContextMenuItems) return false;
      let nextSelectedIds = activeSelectedIds;
      if (targetItem) {
        if (!activeSelectedIds.includes(targetItem.id)) {
          nextSelectedIds = [targetItem.id];
          setSelection(targetItem.id);
        }
      }
      const selectedItems = nextSelectedIds
        .map((id) => allItemsById.get(id))
        .filter((item): item is ConstellationMenuItem => Boolean(item));
      const items = getContextMenuItems({
        targetItem,
        selectedItems,
        selectedIds: nextSelectedIds,
      });
      if (!items.length) return false;
      const estimatedHeight = items.length * 36 + 16;
      const pos = clampContextMenuPosition(
        clientX,
        clientY,
        244,
        estimatedHeight,
        typeof window !== 'undefined' ? window.innerWidth : 1280,
        typeof window !== 'undefined' ? window.innerHeight : 760,
      );
      setHoveredId(null);
      setContextMenu({ x: pos.x, y: pos.y, items });
      return true;
    },
    [activeSelectedIds, allItemsById, getContextMenuItems, setSelection],
  );

  const activePalette = activePage ? getTonePalette(skin, activePage.tone) : skin.primary;
  const activeGroupMeta = activePage ? groupMetaById.get(activePage.id) : undefined;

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
          ? 'fixed inset-0 z-0 h-dvh w-full rounded-none border-0'
          : 'relative w-full rounded-lg border scroll-mt-24'
      } focus:outline-none focus-visible:ring-2 ${gridClassName}`}
      style={{
        borderColor: fullScreen ? 'transparent' : skin.frameBorder,
        background: useShellBackdrop ? 'transparent' : skin.backdropFallbackCss,
        boxShadow: fullScreen
          ? undefined
          : mode === 'dark'
            ? '0 24px 64px rgba(2, 6, 18, 0.62), inset 0 1px 0 rgba(255,255,255,0.06)'
            : '0 10px 28px rgba(24, 34, 48, 0.10)',
      }}
      onKeyDown={(e) => {
        if (e.defaultPrevented) {
          return;
        }
        const owner = findOwningLayer(e.target);
        if (owner && owner !== stageRef.current && owner !== containerRef.current) {
          return;
        }
        if (e.target instanceof HTMLInputElement || e.target instanceof HTMLSelectElement || e.target instanceof HTMLTextAreaElement) {
          return;
        }
        if (e.key === 'Escape') {
          e.preventDefault();
          if (contextMenu) {
            setContextMenu(null);
            return;
          }
          clearSelectionAndOverlay();
          return;
        }

        const pageNodes = activePage?.nodes ?? [];
        const selectedIdx = selectedId ? pageNodes.findIndex((n) => n.id === selectedId) : -1;

        if (selectedIdx >= 0 && (e.key === 'ArrowRight' || e.key === 'ArrowDown' || e.key === 'ArrowLeft' || e.key === 'ArrowUp')) {
          e.preventDefault();
          const delta: 1 | -1 = e.key === 'ArrowRight' || e.key === 'ArrowDown' ? 1 : -1;
          const nextIdx = cycleNodeIndex(selectedIdx, pageNodes.length, delta);
          const nextNode = pageNodes[nextIdx];
          if (nextNode) {
            setHoveredId(null);
            setSelection(nextNode.id);
            if (detailItemId) {
              setDetailTarget(nextNode.id);
              focusNodeLeft(nextNode, cameraZoom);
            } else {
              focusNodeCenter(nextNode, cameraZoom);
            }
          }
          return;
        }

        if (e.key === 'ArrowRight' && nav.hasNext) {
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
        {...{ [LAYER_ATTR]: 'true', [LAYER_KIND_ATTR]: 'canvas' }}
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
        onPointerLeave={(e) => {
          if (!isEventOwnedByLayer(e.target, stageRef.current)) return;
          setPointerOffset({ x: 0, y: 0 });
        }}
        onContextMenu={(e) => {
          if (!isEventOwnedByLayer(e.target, stageRef.current)) return;
          const target = e.target as HTMLElement | null;
          if (target?.closest('button, select, label, input, textarea, a, form, [role="tooltip"], [role="dialog"], [role="menu"], [data-constellation-overlay], [data-constellation-detail-overlay], [data-constellation-context-menu]')) {
            return;
          }
          if (openContextMenuAt(e.clientX, e.clientY, null)) {
            e.preventDefault();
            e.stopPropagation();
          }
        }}
        onDoubleClick={(e) => {
          if (!isEventOwnedByLayer(e.target, stageRef.current)) return;
          const target = e.target as HTMLElement | null;
          if (target?.closest('button, select, label, input, textarea, a, form, [role="tooltip"], [role="dialog"], [role="menu"], [data-constellation-overlay], [data-constellation-detail-overlay], [data-constellation-context-menu]')) {
            return;
          }
          if (activeGroupMeta?.onAdd) {
            e.preventDefault();
            e.stopPropagation();
            activeGroupMeta.onAdd();
          }
        }}
      >
        {/* Floating top overlay controls (canvas title + compact Zoom & Theme controls) */}
        <div
          data-constellation-overlay="true"
          className="pointer-events-none absolute inset-x-0 z-30 flex flex-wrap items-center justify-between gap-2 sm:gap-3 px-3 sm:px-6 pb-2"
          style={{
            top: `max(${effectiveTopOffset}px, env(safe-area-inset-top))`,
            paddingLeft: 'max(0.75rem, env(safe-area-inset-left))',
            paddingRight: 'max(0.75rem, env(safe-area-inset-right))',
          }}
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

          {headerActions && (
            <div className="pointer-events-auto flex flex-wrap items-center gap-2 shrink-0">
              {headerActions}
            </div>
          )}
        </div>

        {/* DEPTH LAYER 0: Continuous Shared Panoramic Parallax Backdrop (skipped when hosted inside persistent root Constellation UI shell) */}
        {!useShellBackdrop && (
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
        )}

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
            const size = Math.min(2.4, Math.max(1.2, Math.round(star.r * 1.45 * 10) / 10));
            return (
              <span
                key={star.id}
                data-star-layer="far"
                data-star-variant="soft"
                className="atax-star-twinkle-soft absolute rounded-full"
                style={
                  {
                    left: `${star.x}px`,
                    top: `${star.y}px`,
                    width: `${size}px`,
                    height: `${size}px`,
                    marginLeft: `${-size / 2}px`,
                    marginTop: `${-size / 2}px`,
                    backgroundColor: skin.ambientStarColor,
                    boxShadow: `0 0 ${size * 1.5}px ${skin.ambientStarColor}55`,
                    '--star-dur': `${star.twinkleDurationSec}s`,
                    '--star-delay': `${star.twinkleDelaySec}s`,
                    '--star-min-opacity': '0.08',
                    '--star-max-opacity': `${Math.min(0.5, Math.max(0.2, star.brightness * 0.6))}`,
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

        {/* DEPTH LAYER 3: Subtle Soft Mid Starfield (no harsh cross-flares) */}
        <div
          aria-hidden="true"
          data-parallax-layer="mid-stars"
          className={`pointer-events-none absolute inset-0 z-[4] origin-center ${transitionClass}`}
          style={{ transform: midStarsTransform.cssTransform }}
        >
          {paginatedLayout.midStars.map((star) => {
            const size = Math.min(3, Math.max(1.5, Math.round(star.r * 1.55 * 10) / 10));
            const isForest = skin.skinId === 'forest';
            return (
              <span
                key={star.id}
                data-star-layer="mid"
                data-star-variant="soft"
                className={`${isForest ? 'atax-spore-drift' : 'atax-star-twinkle-soft'} absolute rounded-full`}
                style={
                  {
                    left: `${star.x}px`,
                    top: `${star.y}px`,
                    width: `${size}px`,
                    height: `${size}px`,
                    marginLeft: `${-size / 2}px`,
                    marginTop: `${-size / 2}px`,
                    backgroundColor: '#f1f5f9',
                    boxShadow: `0 0 ${size * 1.7}px ${skin.ambientStarColor}55`,
                    '--star-dur': `${star.twinkleDurationSec}s`,
                    '--star-delay': `${star.twinkleDelaySec}s`,
                    '--drift-dur': `${star.driftDurationSec}s`,
                    '--drift-delay': `${star.driftDelaySec}s`,
                    '--drift-x': `${star.driftAmpPx}px`,
                    '--star-min-opacity': isForest ? '0.12' : '0.10',
                    '--star-max-opacity': '0.52',
                  } as React.CSSProperties
                }
              />
            );
          })}
        </div>

        {/* DEPTH LAYER 4: Subtle Foreground Stars / Drifting Spores (no X/Y spikes) */}
        <div
          aria-hidden="true"
          data-parallax-layer="near-stars"
          className={`pointer-events-none absolute inset-0 z-[5] origin-center ${transitionClass}`}
          style={{ transform: nearStarsTransform.cssTransform }}
        >
          {paginatedLayout.nearStars.map((star) => {
            const size = Math.min(3.5, Math.max(1.8, Math.round(star.r * 1.65 * 10) / 10));
            const isForest = skin.skinId === 'forest';
            return (
              <span
                key={star.id}
                data-star-layer="near"
                data-star-variant="soft"
                className={`${isForest ? 'atax-spore-drift' : 'atax-star-twinkle-soft'} absolute rounded-full`}
                style={
                  {
                    left: `${star.x}px`,
                    top: `${star.y}px`,
                    width: `${size}px`,
                    height: `${size}px`,
                    marginLeft: `${-size / 2}px`,
                    marginTop: `${-size / 2}px`,
                    backgroundColor: '#f8fafc',
                    boxShadow: `0 0 ${size * 2}px ${skin.ambientStarColor}66`,
                    '--star-dur': `${star.twinkleDurationSec}s`,
                    '--star-delay': `${star.twinkleDelaySec}s`,
                    '--drift-dur': `${star.driftDurationSec}s`,
                    '--drift-delay': `${star.driftDelaySec}s`,
                    '--drift-x': `${star.driftAmpPx}px`,
                    '--star-min-opacity': '0.12',
                    '--star-max-opacity': '0.56',
                  } as React.CSSProperties
                }
              />
            );
          })}
        </div>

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
                  {/* Per-page pan + zoom container centered on the constellation core */}
                  <div
                    data-constellation-stage-transform={isCurrentPage ? 'active' : 'inactive'}
                    data-focus-pan-x={isCurrentPage ? Math.round(focusPan.x) : 0}
                    data-focus-pan-y={isCurrentPage ? Math.round(focusPan.y) : 0}
                    className="atax-camera-pan relative h-full w-full"
                    style={{
                      transform: isCurrentPage
                        ? `translate3d(${Math.round(focusPan.x * 10) / 10}px, ${Math.round(focusPan.y * 10) / 10}px, 0) scale(${cameraZoom})`
                        : `scale(${cameraZoom})`,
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
                      {/* Linked parent-to-child constellation tether lines (e.g. Agora Chat -> Plan nodes) */}
                      {(() => {
                        const nodePosById = new Map(page.nodes.map((n) => [n.id, n]));
                        return page.nodes.map((childNode) => {
                          const childItem = allItemsById.get(childNode.id);
                          if (!childItem?.parentId) return null;
                          const parentNode = nodePosById.get(childItem.parentId);
                          if (!parentNode) return null;
                          return (
                            <line
                              key={`edge-${parentNode.id}-${childNode.id}`}
                              data-constellation-edge={`${parentNode.id}->${childNode.id}`}
                              x1={parentNode.x}
                              y1={parentNode.y}
                              x2={childNode.x}
                              y2={childNode.y}
                              stroke={palette.stroke}
                              strokeWidth={1.35}
                              strokeOpacity={0.55}
                              strokeDasharray="4 4"
                            />
                          );
                        });
                      })()}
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
                      const isSelected = activeSelectedIds.includes(item.id);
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
                              data-selected={isSelected ? 'true' : 'false'}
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
                                event.stopPropagation();
                                setContextMenu(null);
                                const isAdditive = enableMultiSelect && (event.metaKey || event.ctrlKey);
                                if (isAdditive) {
                                  const nextIds = toggleMultiSelection(activeSelectedIds, item.id, true);
                                  setMultiSelection(nextIds);
                                  item.onClick?.(event);
                                  containerRef.current?.focus({ preventScroll: true });
                                  return;
                                }
                                setSelection(item.id);
                                if (detailItemId) {
                                  setDetailTarget(item.id);
                                  focusNodeLeft(node, cameraZoom);
                                } else {
                                  focusNodeCenter(node, cameraZoom);
                                }
                                item.onClick?.(event);
                                containerRef.current?.focus({ preventScroll: true });
                              }}
                              onContextMenu={(event) => {
                                if (!getContextMenuItems) return;
                                event.preventDefault();
                                event.stopPropagation();
                                openContextMenuAt(event.clientX, event.clientY, item);
                              }}
                              onDoubleClick={(event) => {
                                event.stopPropagation();
                                setHoveredId(null);
                                setSelection(item.id);
                                if (item.suppressDetailOverlay) {
                                  if (item.onDoubleClick) item.onDoubleClick();
                                  else onItemEdit?.(item);
                                  return;
                                }
                                focusNodeLeft(node, cameraZoom);
                                setDetailTarget(item.id);
                                item.onDoubleClick?.();
                                if (!item.onDoubleClick && !item.overlayContent && !renderDetailOverlay) {
                                  onItemEdit?.(item);
                                }
                              }}
                              onKeyDown={(event) => {
                                if (event.key === 'Enter' && (isSelected || event.metaKey || event.ctrlKey)) {
                                  event.preventDefault();
                                  setHoveredId(null);
                                  setSelection(item.id);
                                  if (item.suppressDetailOverlay) {
                                    if (item.onDoubleClick) item.onDoubleClick();
                                    else onItemEdit?.(item);
                                    return;
                                  }
                                  focusNodeLeft(node, cameraZoom);
                                  setDetailTarget(item.id);
                                  item.onDoubleClick?.();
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
                              className="pointer-events-none absolute left-1/2 top-full mt-1 -translate-x-1/2 max-w-[110px] sm:max-w-[150px] truncate whitespace-nowrap px-1 text-center text-[11px] font-medium leading-tight"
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

                            {item.allowSpawnChild && item.onSpawnChild && (
                              <button
                                type="button"
                                data-constellation-spawn-handle={item.id}
                                aria-label={item.spawnChildLabel || 'Drag to create connected node'}
                                title={item.spawnChildLabel || 'Drag outward to create a connected Plan node'}
                                onPointerDown={(e) => {
                                  e.stopPropagation();
                                  e.preventDefault();
                                  setSpawnDrag({
                                    sourceId: item.id,
                                    startX: e.clientX,
                                    startY: e.clientY,
                                    currentX: e.clientX,
                                    currentY: e.clientY,
                                    onSpawnChild: item.onSpawnChild,
                                  });
                                }}
                                onClick={(e) => e.stopPropagation()}
                                onDoubleClick={(e) => e.stopPropagation()}
                                className="absolute -right-2 top-1/2 -translate-y-1/2 z-30 flex h-4 w-4 cursor-crosshair items-center justify-center rounded-full bg-transparent text-white/75 opacity-60 hover:opacity-100 hover:scale-125 transition-all"
                              >
                                <span
                                  className="block h-2 w-2 rounded-full"
                                  style={{
                                    backgroundColor: palette.stroke,
                                    boxShadow: `0 0 8px ${palette.glow}`,
                                  }}
                                />
                              </button>
                            )}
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

        {/* Live dashed tether line when dragging outward from a node to spawn a child node */}
        {spawnDrag && (
          <svg
            aria-hidden="true"
            className="pointer-events-none fixed inset-0 z-40 h-dvh w-full overflow-visible"
          >
            <line
              x1={spawnDrag.startX}
              y1={spawnDrag.startY}
              x2={spawnDrag.currentX}
              y2={spawnDrag.currentY}
              stroke={activePalette.stroke}
              strokeWidth={1.75}
              strokeDasharray="6 4"
              strokeOpacity={0.9}
            />
            <circle
              cx={spawnDrag.currentX}
              cy={spawnDrag.currentY}
              r={5}
              fill={activePalette.stroke}
              fillOpacity={0.85}
            />
          </svg>
        )}

        {/* Dynamic Left Navigation Arrow (borderless floating icon, zero round banner) */}
        {nav.hasPrev && prevPage && (
          <button
            type="button"
            data-testid="constellation-arrow-left"
            aria-label={`Previous constellation: ${prevPage.label}`}
            title={`Previous: ${prevPage.label}`}
            onClick={() => goToPage(nav.activeIndex - 1)}
            className="atax-arrow-beacon absolute left-1.5 sm:left-5 top-[44%] z-30 flex h-11 w-11 cursor-pointer touch-manipulation items-center justify-center border-0 bg-transparent p-0 transition-all duration-150 hover:scale-125 focus:outline-none focus-visible:ring-1 focus-visible:ring-white/40"
            style={
              {
                '--arrow-nudge': '-4px',
                color: activePalette.headerText,
                opacity: 0.78,
                filter: mode === 'dark' ? 'drop-shadow(0 2px 10px rgba(0,0,0,0.9))' : undefined,
              } as React.CSSProperties
            }
          >
            <ChevronLeft className="h-6 w-6" aria-hidden="true" />
          </button>
        )}

        {/* Dynamic Right Navigation Arrow (borderless floating icon, zero round banner) */}
        {nav.hasNext && nextPage && (
          <button
            type="button"
            data-testid="constellation-arrow-right"
            aria-label={`Next constellation: ${nextPage.label}`}
            title={`Next: ${nextPage.label}`}
            onClick={() => goToPage(nav.activeIndex + 1)}
            className="atax-arrow-beacon absolute right-1.5 sm:right-5 top-[44%] z-30 flex h-11 w-11 cursor-pointer touch-manipulation items-center justify-center border-0 bg-transparent p-0 transition-all duration-150 hover:scale-125 focus:outline-none focus-visible:ring-1 focus-visible:ring-white/40"
            style={
              {
                '--arrow-nudge': '4px',
                color: activePalette.headerText,
                opacity: 0.78,
                filter: mode === 'dark' ? 'drop-shadow(0 2px 10px rgba(0,0,0,0.9))' : undefined,
              } as React.CSSProperties
            }
          >
            <ChevronRight className="h-6 w-6" aria-hidden="true" />
          </button>
        )}

        {/* Active Constellation Bottom Title & Subtle Page Indicator Dots */}
        {activePage && (
          <div
            data-testid="constellation-active-section-title"
            data-constellation-group-header={activePage.id}
            data-constellation-overlay="true"
            aria-live="polite"
            className="atax-section-title-fade absolute left-1/2 z-20 flex w-full max-w-[min(560px,calc(100%-2rem))] flex-col items-center px-3 sm:px-4 text-center"
            style={{
              bottom: fullScreen && footerSlot
                ? 'calc(72px + env(safe-area-inset-bottom))'
                : 'max(20px, env(safe-area-inset-bottom))',
              transform: `translate(-50%, ${titleTransitioning ? '10px' : '0px'})`,
              opacity: titleTransitioning ? 0 : 0.96,
            }}
          >
            <div
              className="pointer-events-none font-display font-bold uppercase tracking-[0.16em] sm:tracking-[0.2em] leading-tight"
              style={{
                fontSize: 'clamp(0.95rem, 0.75rem + 1vw, 1.25rem)',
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
                      className="flex min-h-[28px] min-w-[28px] cursor-pointer touch-manipulation items-center justify-center rounded-full bg-transparent p-1.5 transition-all duration-300 focus:outline-none focus-visible:ring-2"
                    >
                      <span
                        aria-hidden="true"
                        className="block rounded-full transition-all duration-300"
                        style={{
                          width: isActive ? '24px' : '8px',
                          height: '8px',
                          backgroundColor: isActive ? pipPalette.stroke : skin.ambientStarColor,
                          opacity: isActive ? 0.95 : 0.34,
                          boxShadow: isActive ? `0 0 12px ${pipPalette.glow}` : undefined,
                        }}
                      />
                    </button>
                  );
                })}
              </div>
            )}
          </div>
        )}

        {/* Optional Transparent Clock-Face-Style Floating Notices */}
        {floatingNotices && (
          <div
            data-constellation-overlay="true"
            className="pointer-events-none absolute left-3 right-3 sm:left-6 sm:right-auto z-25 flex flex-col gap-2 max-w-none sm:max-w-[340px]"
            style={{ top: `${effectiveTopOffset + 54}px` }}
          >
            <div className="pointer-events-auto">{floatingNotices}</div>
          </div>
        )}

        {/* Unscaled Floating Transparent Hover Details Card */}
        {hoveredEntry && hoverPlacement && (() => {
          const palette = getTonePalette(skin, hoveredEntry.page.tone);
          const { item } = hoveredEntry;
          return (
            <BaseTransparentWidget
              variant="notice"
              role="tooltip"
              data-testid="constellation-hover-card"
              onMouseEnter={() => setHoveredId(item.id)}
              onMouseLeave={() => setHoveredId(null)}
              className="absolute z-40 w-[min(360px,calc(100%-24px))] px-3.5 sm:px-4 py-3 transition-opacity duration-150"
              style={{
                left: `${hoverPlacement.leftPx}px`,
                top: `${hoverPlacement.topPx}px`,
                backgroundColor: mode === 'dark' ? 'rgba(6, 12, 26, 0.56)' : palette.cardBg,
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
                <button
                  type="button"
                  aria-label={`Open details for ${item.title}`}
                  onClick={(event) => {
                    event.stopPropagation();
                    setHoveredId(null);
                    setSelection(item.id);
                    if (hoveredEntry.node) focusNodeLeft(hoveredEntry.node, cameraZoom);
                    setDetailTarget(item.id);
                  }}
                  className="shrink-0 p-1 text-white/60 hover:text-white transition-colors cursor-pointer"
                >
                  <Pencil className="h-3.5 w-3.5" aria-hidden="true" />
                </button>
              </div>

              {item.description && (
                <p
                  className="mt-2 text-xs leading-relaxed"
                  style={{ color: palette.labelText, opacity: 0.88 }}
                >
                  {item.description}
                </p>
              )}

              {item.detailBody && <div className="mt-2">{item.detailBody}</div>}

              <div
                className="mt-2 flex flex-wrap items-center justify-between gap-x-3 gap-y-1 text-[10px] font-mono"
                style={{ color: palette.subtitleText }}
              >
                <span className="truncate">{item.meta || hoveredEntry.page.label}</span>
                <span className="shrink-0">{hoverHint}</span>
              </div>
            </BaseTransparentWidget>
          );
        })()}

        {/* Double-click Right-Side Transparent Details & Controls Overlay Window */}
        {activeDetailEntry && (() => {
          const { item, page } = activeDetailEntry;
          const palette = getTonePalette(skin, page.tone);
          const closeOverlay = () => {
            setDetailTarget(null);
            if (activeDetailEntry.node) {
              focusNodeCenter(activeDetailEntry.node, cameraZoom);
            } else {
              setFocusPan({ x: 0, y: 0 });
            }
          };
          const customOverlay = renderDetailOverlay?.(item, closeOverlay);
          return (
            <BaseTransparentWidget
              as="aside"
              role="dialog"
              aria-label={`${item.title} details`}
              data-constellation-detail-overlay="true"
              data-constellation-overlay="true"
              data-testid="constellation-detail-overlay"
              variant="overlay"
              className={`absolute z-40 flex flex-col overflow-hidden inset-x-3 sm:inset-x-auto sm:right-6 ${item.overlayWidthClass || 'w-auto sm:w-[min(64vw,860px)] sm:max-w-[calc(100vw-48px)]'}`}
              style={{
                top: `max(${effectiveTopOffset + 48}px, calc(env(safe-area-inset-top) + 48px))`,
                bottom: footerSlot && fullScreen
                  ? 'calc(72px + env(safe-area-inset-bottom))'
                  : 'max(16px, env(safe-area-inset-bottom))',
              }}
              onPointerDown={(e) => e.stopPropagation()}
              onWheel={(e) => e.stopPropagation()}
            >
              <div className="flex shrink-0 items-start justify-between gap-3 px-5 py-3.5">
                <div className="min-w-0">
                  <div className="flex items-center gap-2.5 min-w-0">
                    <span className="shrink-0 opacity-85" style={{ color: item.badgeColor || palette.nodeIcon }}>
                      {item.icon}
                    </span>
                    <h3 className="truncate font-display text-base font-semibold tracking-wide text-white/95">
                      {item.title}
                    </h3>
                    {item.statusLabel && (
                      <span className="shrink-0 font-mono text-[10px] uppercase tracking-wider text-white/60">
                        {item.statusLabel}
                      </span>
                    )}
                  </div>
                  {(item.overlaySubtitle || item.subtitle || item.meta) && (
                    <p className="mt-1 font-mono text-[11px] text-white/55 truncate">
                      {[item.overlaySubtitle || item.subtitle, item.meta].filter(Boolean).join(' · ')}
                    </p>
                  )}
                </div>
                <button
                  type="button"
                  data-testid="constellation-detail-close"
                  aria-label="Close details overlay"
                  onClick={closeOverlay}
                  className="shrink-0 inline-flex min-h-[36px] sm:min-h-0 items-center gap-1 px-2.5 py-2 sm:px-2 sm:py-1 text-[11px] font-mono uppercase tracking-wider text-white/60 hover:text-white transition-colors cursor-pointer touch-manipulation"
                >
                  <X className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>Close</span>
                </button>
              </div>

              <div
                className={
                  item.overlayFlush
                    ? 'flex-1 min-h-0 flex flex-col overflow-hidden'
                    : 'flex-1 min-h-0 overflow-y-auto px-5 py-4 space-y-4'
                }
              >
                {customOverlay ?? item.overlayContent ?? (
                  <div className="space-y-3">
                    {item.description && (
                      <p className="text-xs leading-relaxed text-white/80">
                        {item.description}
                      </p>
                    )}
                    {item.detailBody && <div>{item.detailBody}</div>}
                    {(item.onDoubleClick || onItemEdit) && (
                      <div className="pt-2">
                        <button
                          type="button"
                          onClick={() => {
                            if (item.onDoubleClick) item.onDoubleClick();
                            else onItemEdit?.(item);
                          }}
                          className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-mono uppercase tracking-wider text-white/90 hover:text-white transition-colors cursor-pointer"
                          style={{
                            backgroundColor: 'rgba(255,255,255,0.08)',
                            outline: '1px solid rgba(255,255,255,0.18)',
                          }}
                        >
                          <Pencil className="w-3.5 h-3.5" aria-hidden="true" />
                          Open Editor
                        </button>
                      </div>
                    )}
                  </div>
                )}
              </div>
            </BaseTransparentWidget>
          );
        })()}

        {/* Marquee Drag-Selection Box */}
        {marqueeRect && marqueeRect.width > 2 && marqueeRect.height > 2 && (
          <div
            aria-hidden="true"
            data-testid="constellation-marquee-box"
            className="pointer-events-none absolute z-30 rounded-[2px] border border-sky-400/80 bg-sky-400/15"
            style={{
              left: `${marqueeRect.x}px`,
              top: `${marqueeRect.y}px`,
              width: `${marqueeRect.width}px`,
              height: `${marqueeRect.height}px`,
            }}
          />
        )}

        {/* Subtle Multi-Selection Counter */}
        {activeSelectedIds.length > 1 && !detailItemId && (
          <div
            data-constellation-overlay="true"
            data-testid="constellation-multiselect-count"
            className="pointer-events-auto absolute left-1/2 -translate-x-1/2 z-30 flex items-center gap-3 px-3 py-1 text-[11px] font-mono text-white/85 bg-slate-950/75 border border-white/15 rounded-[3px] backdrop-blur-md"
            style={{
              bottom: footerSlot && fullScreen
                ? 'calc(76px + env(safe-area-inset-bottom))'
                : 'max(18px, env(safe-area-inset-bottom))',
            }}
            onPointerDown={(e) => e.stopPropagation()}
          >
            <span>{activeSelectedIds.length} selected</span>
            {getContextMenuItems && (
              <span className="text-white/45">Right-click for actions</span>
            )}
            <button
              type="button"
              onClick={() => clearSelectionAndOverlay()}
              className="text-sky-300 hover:text-white cursor-pointer"
            >
              Clear
            </button>
          </div>
        )}

        {/* Floating Right-Click Context Menu */}
        {contextMenu && (
          <LayerIsolationBoundary
            kind="menu"
            role="menu"
            data-constellation-context-menu="true"
            data-testid="constellation-context-menu"
            className="fixed z-[90] min-w-[216px] max-w-[290px] rounded-[4px] border border-white/[0.14] bg-[#080f1f]/92 py-1.5 text-xs text-white/90 shadow-[0_18px_48px_rgba(0,0,0,0.62)] backdrop-blur-xl"
            style={{
              left: `${contextMenu.x}px`,
              top: `${contextMenu.y}px`,
            }}
          >
            {contextMenu.items.map((menuItem) => (
              <button
                key={menuItem.id}
                type="button"
                role="menuitem"
                disabled={menuItem.disabled}
                data-testid={`constellation-ctx-${menuItem.id}`}
                onClick={() => {
                  if (menuItem.disabled) return;
                  setContextMenu(null);
                  menuItem.onSelect();
                }}
                className={`flex w-full items-center gap-2.5 px-3.5 py-2 text-left transition-colors cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed ${
                  menuItem.danger
                    ? 'text-rose-300 hover:bg-rose-500/15 hover:text-rose-200'
                    : 'text-white/90 hover:bg-white/[0.09] hover:text-white'
                }`}
              >
                {menuItem.icon && <span className="shrink-0 opacity-85">{menuItem.icon}</span>}
                <span className="truncate">{menuItem.label}</span>
              </button>
            ))}
          </LayerIsolationBoundary>
        )}
      </div>

      {/* Optional contextual footer (floated as transparent overlay in fullScreen mode) */}
      {footerSlot && (
        <BaseTransparentWidget
          variant="notice"
          data-constellation-overlay="true"
          className={
            fullScreen
              ? 'fixed inset-x-3 sm:inset-x-auto sm:left-1/2 sm:-translate-x-1/2 z-30 max-w-[calc(100%-1.5rem)] px-3 sm:px-4 py-2'
              : 'relative z-20 px-3 sm:px-5 py-2.5'
          }
          style={fullScreen ? { bottom: 'max(0.75rem, env(safe-area-inset-bottom))' } : undefined}
        >
          {footerSlot}
        </BaseTransparentWidget>
      )}
    </div>
  );
}
