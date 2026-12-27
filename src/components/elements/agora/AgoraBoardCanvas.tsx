import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowRight,
  Box,
  Frame,
  Globe,
  GripVertical,
  LayoutTemplate,
  MessageSquarePlus,
  Minus,
  PenTool,
  StickyNote,
  Trash2,
  Type,
  X,
} from 'lucide-react';
import type {
  AgoraBoardRecord,
  BoardAnchorSide,
  BoardArrowBinding,
  BoardArrowElement,
  BoardArrowRouting,
  BoardBlueprintId,
  BoardBounds,
  BoardBrowserElement,
  BoardElement,
  BoardElementReference,
  BoardElementStyle,
  BoardFrameElement,
  BoardPoint,
  BoardShapeElement,
  BoardShapeKind,
  BoardStickyElement,
  BoardTextElement,
  BoardTool,
  BoardViewport,
} from '../../../types/agoraBoard';
import { BOARD_ELEMENT_DND_MIME } from '../../../types/agoraBoard';
import {
  BOARD_GRID_SIZE,
  BOARD_STICKY_TONES,
  DEFAULT_BOARD_STYLE,
  buildBoardElementReference,
  computeArrowSvgPath,
  createArrowElement,
  createBlueprintElements,
  createBrowserElement,
  createFrameElement,
  createShapeElement,
  createStickyElement,
  createStrokeElement,
  createTextElement,
  exportBoardToSvg,
  findNearestAnchor,
  fitBoundsToViewport,
  getElementBounds,
  getElementDisplayTitle,
  getSelectionBounds,
  getShapeAnchorPoint,
  hitTestBoardElement,
  isConnectableElement,
  makeBoardId,
  normalizeRect,
  resolveArrowEndpoints,
  screenToWorld,
  selectElementsInMarquee,
  smoothStrokePath,
  snapCoord,
  zoomBoardAtPoint,
} from '../../../utils/agoraBoard';
import {
  ArrowHeadMarkers,
  ShapeSvgGeometry,
  resolveMarkerUrl,
  strokeDashArray,
} from './BoardShapeRenderer';
import { AgoraBrowserNode } from './AgoraBrowserNode';
import {
  AgoraBoardStyleInspector,
  AgoraBoardToolDock,
  AgoraBoardTopBar,
  AgoraBoardZoomControls,
} from './AgoraBoardToolbar';

interface AgoraBoardCanvasProps {
  boards: AgoraBoardRecord[];
  activeBoard: AgoraBoardRecord;
  canUndo: boolean;
  canRedo: boolean;
  refreshTick: number;
  scopedWorkerId?: string | null;
  scopedChannelTitle?: string | null;
  initialBrowserSessionId?: string | null;
  initialBrowserAutoLive?: 'view' | 'interact' | null;
  initialBrowserProviderSessionId?: string | null;
  initialBrowserStartUrl?: string | null;
  focusRequest?: { elementId: string; nonce: number } | null;
  spawnBrowserNonce?: number;
  onSelectBoard: (boardId: string) => void;
  onCreateBoard: () => void;
  onRenameBoard: (boardId: string, name: string) => void;
  onDuplicateBoard: (boardId: string) => void;
  onDeleteBoard: (boardId: string) => void;
  onCommitElements: (elements: BoardElement[]) => void;
  onPreviewElements: (elements: BoardElement[]) => void;
  onUpdateBoardMeta: (patch: Partial<Pick<AgoraBoardRecord, 'viewport' | 'gridVisible' | 'snapToGrid'>>) => void;
  onUndo: () => void;
  onRedo: () => void;
  onImportBoardJson: (jsonText: string) => void;
  onReferenceElementsInChat: (refs: BoardElementReference[]) => void;
  onPointerDragOverChatChange: (over: boolean) => void;
  onSessionCountChange?: (counts: { total: number; matchingWorker: number }) => void;
}

type DragInteraction =
  | { kind: 'pan'; startX: number; startY: number; origVx: number; origVy: number }
  | { kind: 'marquee'; startWorld: BoardPoint; currentWorld: BoardPoint }
  | {
      kind: 'move';
      startWorld: BoardPoint;
      origPositions: Map<string, { x: number; y: number; x1?: number; y1?: number; x2?: number; y2?: number; points?: BoardPoint[] }>;
      moved: boolean;
      elementIds: string[];
    }
  | {
      kind: 'resize';
      elementId: string;
      handle: 'nw' | 'n' | 'ne' | 'e' | 'se' | 's' | 'sw' | 'w';
      startWorld: BoardPoint;
      orig: BoardBounds;
    }
  | {
      kind: 'create-box';
      tool: 'shape' | 'frame';
      startWorld: BoardPoint;
      currentWorld: BoardPoint;
    }
  | {
      kind: 'create-arrow';
      tool: 'arrow' | 'line';
      startWorld: BoardPoint;
      currentWorld: BoardPoint;
      startBinding: BoardArrowBinding | null;
      endBinding: BoardArrowBinding | null;
    }
  | {
      kind: 'stroke';
      highlighter: boolean;
      points: BoardPoint[];
    };

function downloadTextFile(filename: string, content: string, mime: string) {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 500);
}

function getElementIcon(kind: BoardElement['kind']) {
  switch (kind) {
    case 'browser': return Globe;
    case 'frame': return Frame;
    case 'sticky': return StickyNote;
    case 'text': return Type;
    case 'arrow': return ArrowRight;
    case 'line': return Minus;
    case 'stroke': return PenTool;
    default: return Box;
  }
}

export function AgoraBoardCanvas({
  boards,
  activeBoard,
  canUndo,
  canRedo,
  refreshTick,
  scopedWorkerId = null,
  scopedChannelTitle = null,
  initialBrowserSessionId = null,
  initialBrowserAutoLive = null,
  initialBrowserProviderSessionId = null,
  initialBrowserStartUrl = null,
  focusRequest = null,
  spawnBrowserNonce = 0,
  onSelectBoard,
  onCreateBoard,
  onRenameBoard,
  onDuplicateBoard,
  onDeleteBoard,
  onCommitElements,
  onPreviewElements,
  onUpdateBoardMeta,
  onUndo,
  onRedo,
  onImportBoardJson,
  onReferenceElementsInChat,
  onPointerDragOverChatChange,
  onSessionCountChange,
}: AgoraBoardCanvasProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const lastSpawnNonceRef = useRef(0);

  const [size, setSize] = useState({ width: 1200, height: 760 });
  const [activeTool, setActiveTool] = useState<BoardTool>('select');
  const [activeShape, setActiveShape] = useState<BoardShapeKind>('round-rect');
  const [defaultStyle, setDefaultStyle] = useState<BoardElementStyle>(DEFAULT_BOARD_STYLE);
  const [defaultRouting, setDefaultRouting] = useState<BoardArrowRouting>('curved');
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [highlightedId, setHighlightedId] = useState<string | null>(null);
  const [spacePressed, setSpacePressed] = useState(false);
  const [layersOpen, setLayersOpen] = useState(false);
  const [minimapOpen, setMinimapOpen] = useState(false);
  const [hoveredConnectId, setHoveredConnectId] = useState<string | null>(null);
  const [activeDragPreview, setActiveDragPreview] = useState<DragInteraction | null>(null);

  const dragRef = useRef<DragInteraction | null>(null);
  const elementsRef = useRef<BoardElement[]>(activeBoard.elements);
  elementsRef.current = activeBoard.elements;

  const viewport = activeBoard.viewport || { x: 0, y: 0, zoom: 1 };
  const viewportRef = useRef<BoardViewport>(viewport);
  viewportRef.current = viewport;

  // Observe canvas container dimensions
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const update = () => {
      const r = el.getBoundingClientRect();
      if (r.width > 0 && r.height > 0) setSize({ width: r.width, height: r.height });
    };
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // Reset selection when switching boards
  useEffect(() => {
    setSelectedIds([]);
    setEditingId(null);
  }, [activeBoard.id]);

  // Focus & pulse element when clicked from chat reference chip
  useEffect(() => {
    if (!focusRequest) return;
    const target = activeBoard.elements.find((e) => e.id === focusRequest.elementId);
    if (!target) return;
    const b = getElementBounds(target, activeBoard.elements);
    const nextVp = fitBoundsToViewport(b, size.width, size.height, 140);
    onUpdateBoardMeta({ viewport: nextVp });
    setSelectedIds([target.id]);
    setHighlightedId(target.id);
    const timer = window.setTimeout(() => setHighlightedId(null), 1600);
    return () => window.clearTimeout(timer);
  }, [focusRequest?.nonce]);

  // Spawn or focus embedded Browser Node on demand (e.g. clicking Browser button in Chat view)
  useEffect(() => {
    if (!spawnBrowserNonce || spawnBrowserNonce === lastSpawnNonceRef.current) return;
    lastSpawnNonceRef.current = spawnBrowserNonce;
    const existing = elementsRef.current.find((e) => e.kind === 'browser');
    if (existing) {
      const nextVp = fitBoundsToViewport(getElementBounds(existing, elementsRef.current), size.width, size.height, 110);
      onUpdateBoardMeta({ viewport: nextVp });
      setSelectedIds([existing.id]);
      setHighlightedId(existing.id);
      window.setTimeout(() => setHighlightedId(null), 1500);
      return;
    }
    const center = screenToWorld(size.width * 0.42, size.height * 0.48, viewportRef.current);
    const maxZ = elementsRef.current.reduce((m, e) => Math.max(m, e.zIndex || 0), 0);
    const browserEl = createBrowserElement(
      center.x - 280,
      center.y - 210,
      initialBrowserStartUrl || 'https://example.com',
      scopedChannelTitle ? `${scopedChannelTitle} Browser` : 'Shared Browser',
      maxZ + 1,
      initialBrowserSessionId
    );
    onCommitElements([...elementsRef.current, browserEl]);
    setSelectedIds([browserEl.id]);
    setActiveTool('select');
  }, [spawnBrowserNonce]);

  const sortedElements = useMemo(
    () => [...activeBoard.elements].sort((a, b) => (a.zIndex || 0) - (b.zIndex || 0)),
    [activeBoard.elements]
  );

  const selectedElements = useMemo(
    () => activeBoard.elements.filter((e) => selectedIds.includes(e.id)),
    [activeBoard.elements, selectedIds]
  );

  const primarySelected = selectedElements.length > 0 ? selectedElements[0] : null;
  const inspectorStyle = primarySelected ? primarySelected.style : defaultStyle;
  const inspectorRouting =
    primarySelected && (primarySelected.kind === 'arrow' || primarySelected.kind === 'line')
      ? primarySelected.routing
      : activeTool === 'arrow'
        ? defaultRouting
        : undefined;

  const isTypingInInput = (target: EventTarget | null): boolean => {
    if (!(target instanceof HTMLElement)) return false;
    return Boolean(target.closest('input, textarea, select, [contenteditable="true"]'));
  };

  const handleDuplicateSelected = useCallback(() => {
    if (selectedIds.length === 0) return;
    let maxZ = elementsRef.current.reduce((m, e) => Math.max(m, e.zIndex || 0), 0);
    const copies: BoardElement[] = [];
    const newIds: string[] = [];
    for (const el of elementsRef.current) {
      if (!selectedIds.includes(el.id)) continue;
      maxZ += 1;
      const newId = makeBoardId(el.kind.slice(0, 3));
      newIds.push(newId);
      if (el.kind === 'arrow' || el.kind === 'line') {
        copies.push({
          ...el,
          id: newId,
          x: el.x + 28,
          y: el.y + 28,
          x1: el.x1 + 28,
          y1: el.y1 + 28,
          x2: el.x2 + 28,
          y2: el.y2 + 28,
          startBinding: null,
          endBinding: null,
          zIndex: maxZ,
          updatedAt: Date.now(),
        });
      } else if (el.kind === 'stroke') {
        copies.push({
          ...el,
          id: newId,
          x: el.x + 28,
          y: el.y + 28,
          points: el.points.map((p) => ({ x: p.x + 28, y: p.y + 28 })),
          zIndex: maxZ,
          updatedAt: Date.now(),
        });
      } else {
        copies.push({
          ...el,
          id: newId,
          x: el.x + 28,
          y: el.y + 28,
          zIndex: maxZ,
          updatedAt: Date.now(),
        });
      }
    }
    onCommitElements([...elementsRef.current, ...copies]);
    setSelectedIds(newIds);
  }, [selectedIds, onCommitElements]);

  const handleDeleteSelected = useCallback(() => {
    if (selectedIds.length === 0) return;
    const delSet = new Set(selectedIds);
    const next = elementsRef.current.filter(
      (el) =>
        !delSet.has(el.id) &&
        !(
          (el.kind === 'arrow' || el.kind === 'line') &&
          ((el.startBinding && delSet.has(el.startBinding.elementId)) ||
            (el.endBinding && delSet.has(el.endBinding.elementId)))
        )
    );
    onCommitElements(next);
    setSelectedIds([]);
  }, [selectedIds, onCommitElements]);

  // Keyboard shortcuts
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (isTypingInInput(e.target)) {
        if (e.key === 'Escape') setEditingId(null);
        return;
      }
      if (e.code === 'Space') {
        e.preventDefault();
        setSpacePressed(true);
        return;
      }
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        if (e.shiftKey) onRedo();
        else onUndo();
        return;
      }
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'd') {
        e.preventDefault();
        handleDuplicateSelected();
        return;
      }
      if (e.key === 'Delete' || e.key === 'Backspace') {
        if (selectedIds.length > 0) {
          e.preventDefault();
          handleDeleteSelected();
        }
        return;
      }
      if (e.key === 'Escape') {
        setEditingId(null);
        setSelectedIds([]);
        setActiveTool('select');
        return;
      }
      switch (e.key.toLowerCase()) {
        case 'v': setActiveTool('select'); break;
        case 'h': setActiveTool('hand'); break;
        case 'd': setActiveTool('draw'); break;
        case 'm': setActiveTool('highlighter'); break;
        case 'e': setActiveTool('eraser'); break;
        case 's': setActiveTool('shape'); break;
        case 'a': setActiveTool('arrow'); break;
        case 'l': setActiveTool('line'); break;
        case 't': setActiveTool('text'); break;
        case 'n': setActiveTool('sticky'); break;
        case 'f': setActiveTool('frame'); break;
        case 'b': setActiveTool('browser'); break;
      }
    };
    const onKeyUp = (e: KeyboardEvent) => {
      if (e.code === 'Space') setSpacePressed(false);
    };
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
    };
  }, [selectedIds, onUndo, onRedo, handleDuplicateSelected, handleDeleteSelected]);

  const clientToWorld = useCallback((clientX: number, clientY: number): BoardPoint => {
    const rect = containerRef.current?.getBoundingClientRect();
    if (!rect) return { x: 0, y: 0 };
    return screenToWorld(clientX - rect.left, clientY - rect.top, viewportRef.current);
  }, []);

  const isOverChatDropzone = (clientX: number, clientY: number): boolean => {
    if (typeof document === 'undefined') return false;
    const hitEls = document.elementsFromPoint(clientX, clientY);
    return hitEls.some((el) => el instanceof HTMLElement && el.dataset.boardChatDropzone === 'true');
  };

  const handleUpdateElement = useCallback(
    (id: string, patch: Partial<BoardElement>, commit = true) => {
      const next = elementsRef.current.map((el) =>
        el.id === id ? ({ ...el, ...patch, id: el.id, kind: el.kind, updatedAt: Date.now() } as BoardElement) : el
      );
      if (commit) onCommitElements(next);
      else onPreviewElements(next);
    },
    [onCommitElements, onPreviewElements]
  );

  const handleStyleChange = (patch: Partial<BoardElementStyle>) => {
    setDefaultStyle((prev) => ({ ...prev, ...patch }));
    if (selectedIds.length === 0) return;
    const sel = new Set(selectedIds);
    const next = elementsRef.current.map((el) =>
      sel.has(el.id) ? ({ ...el, style: { ...el.style, ...patch }, updatedAt: Date.now() } as BoardElement) : el
    );
    onCommitElements(next);
  };

  const handleRoutingChange = (routing: BoardArrowRouting) => {
    setDefaultRouting(routing);
    if (selectedIds.length === 0) return;
    const sel = new Set(selectedIds);
    const next = elementsRef.current.map((el) =>
      sel.has(el.id) && (el.kind === 'arrow' || el.kind === 'line')
        ? { ...el, routing, updatedAt: Date.now() }
        : el
    );
    onCommitElements(next);
  };

  const handleToggleLock = () => {
    if (!primarySelected) return;
    const nextLocked = !primarySelected.locked;
    const sel = new Set(selectedIds);
    onCommitElements(
      elementsRef.current.map((el) => (sel.has(el.id) ? { ...el, locked: nextLocked } : el))
    );
  };

  const handleSendElementsToChat = useCallback(
    (ids: string[]) => {
      const refs = ids
        .map((id) => activeBoard.elements.find((e) => e.id === id))
        .filter((e): e is BoardElement => Boolean(e))
        .map((el) => buildBoardElementReference(activeBoard, el));
      if (refs.length > 0) onReferenceElementsInChat(refs);
    },
    [activeBoard, onReferenceElementsInChat]
  );

  const startDragToChatPayload = (e: React.DragEvent, ids: string[]) => {
    const refs = ids
      .map((id) => activeBoard.elements.find((el) => el.id === id))
      .filter((el): el is BoardElement => Boolean(el))
      .map((el) => buildBoardElementReference(activeBoard, el));
    e.dataTransfer.setData(BOARD_ELEMENT_DND_MIME, JSON.stringify(refs));
    e.dataTransfer.setData('text/plain', `atax-el:${ids.join(',')}`);
    e.dataTransfer.effectAllowed = 'link';
  };

  const handleStartAnchorArrow = (e: React.PointerEvent, sourceId: string, anchor: BoardAnchorSide) => {
    e.stopPropagation();
    const src = elementsRef.current.find((el) => el.id === sourceId);
    if (!src) return;
    const pt = getShapeAnchorPoint(src, anchor);
    const drag: DragInteraction = {
      kind: 'create-arrow',
      tool: 'arrow',
      startWorld: pt,
      currentWorld: pt,
      startBinding: { elementId: sourceId, anchor },
      endBinding: null,
    };
    dragRef.current = drag;
    setActiveDragPreview(drag);
  };

  const handleCanvasPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if ((e.target as HTMLElement).closest('[data-board-chrome="true"]')) return;
    if (e.button === 1 || activeTool === 'hand' || spacePressed) {
      e.preventDefault();
      dragRef.current = {
        kind: 'pan',
        startX: e.clientX,
        startY: e.clientY,
        origVx: viewport.x,
        origVy: viewport.y,
      };
      return;
    }
    if (e.button !== 0) return;

    const pt = clientToWorld(e.clientX, e.clientY);
    const maxZ = elementsRef.current.reduce((m, el) => Math.max(m, el.zIndex || 0), 0);

    if (activeTool === 'eraser') {
      const hit = [...sortedElements].reverse().find((el) => hitTestBoardElement(el, pt, elementsRef.current));
      if (hit && !hit.locked) {
        onCommitElements(elementsRef.current.filter((el) => el.id !== hit.id));
      }
      return;
    }

    if (activeTool === 'sticky') {
      const sticky = createStickyElement(
        snapCoord(pt.x - 105, BOARD_GRID_SIZE, activeBoard.snapToGrid),
        snapCoord(pt.y - 74, BOARD_GRID_SIZE, activeBoard.snapToGrid),
        '',
        elementsRef.current.length,
        maxZ + 1
      );
      onCommitElements([...elementsRef.current, sticky]);
      setSelectedIds([sticky.id]);
      setEditingId(sticky.id);
      setActiveTool('select');
      return;
    }

    if (activeTool === 'text') {
      const txt = createTextElement(
        snapCoord(pt.x, BOARD_GRID_SIZE, activeBoard.snapToGrid),
        snapCoord(pt.y, BOARD_GRID_SIZE, activeBoard.snapToGrid),
        'Text',
        { stroke: defaultStyle.stroke, fontSize: 16 },
        maxZ + 1
      );
      onCommitElements([...elementsRef.current, txt]);
      setSelectedIds([txt.id]);
      setEditingId(txt.id);
      setActiveTool('select');
      return;
    }

    if (activeTool === 'browser') {
      const brw = createBrowserElement(
        snapCoord(pt.x - 280, BOARD_GRID_SIZE, activeBoard.snapToGrid),
        snapCoord(pt.y - 210, BOARD_GRID_SIZE, activeBoard.snapToGrid),
        initialBrowserStartUrl || 'https://example.com',
        scopedChannelTitle ? `${scopedChannelTitle} Browser` : 'Shared Browser',
        maxZ + 1,
        initialBrowserSessionId
      );
      onCommitElements([...elementsRef.current, brw]);
      setSelectedIds([brw.id]);
      setActiveTool('select');
      return;
    }

    if (activeTool === 'draw' || activeTool === 'highlighter') {
      const drag: DragInteraction = {
        kind: 'stroke',
        highlighter: activeTool === 'highlighter',
        points: [pt],
      };
      dragRef.current = drag;
      setActiveDragPreview(drag);
      return;
    }

    if (activeTool === 'shape' || activeTool === 'frame') {
      const drag: DragInteraction = {
        kind: 'create-box',
        tool: activeTool,
        startWorld: pt,
        currentWorld: pt,
      };
      dragRef.current = drag;
      setActiveDragPreview(drag);
      return;
    }

    if (activeTool === 'arrow' || activeTool === 'line') {
      const snap = activeTool === 'arrow' ? findNearestAnchor(pt, elementsRef.current, new Set(), 34) : null;
      const startPt = snap ? snap.point : pt;
      const drag: DragInteraction = {
        kind: 'create-arrow',
        tool: activeTool,
        startWorld: startPt,
        currentWorld: startPt,
        startBinding: snap ? { elementId: snap.elementId, anchor: snap.anchor } : null,
        endBinding: null,
      };
      dragRef.current = drag;
      setActiveDragPreview(drag);
      return;
    }

    // Select tool: check element hit or begin marquee
    const hit = [...sortedElements].reverse().find((el) => hitTestBoardElement(el, pt, elementsRef.current));
    if (hit) {
      if (editingId && editingId !== hit.id) setEditingId(null);
      const nextSel = e.shiftKey
        ? selectedIds.includes(hit.id)
          ? selectedIds.filter((id) => id !== hit.id)
          : [...selectedIds, hit.id]
        : selectedIds.includes(hit.id)
          ? selectedIds
          : [hit.id];
      setSelectedIds(nextSel);

      if (!hit.locked && editingId !== hit.id) {
        const origPositions = new Map<
          string,
          { x: number; y: number; x1?: number; y1?: number; x2?: number; y2?: number; points?: BoardPoint[] }
        >();
        for (const el of elementsRef.current) {
          if (!nextSel.includes(el.id) || el.locked) continue;
          if (el.kind === 'arrow' || el.kind === 'line') {
            origPositions.set(el.id, { x: el.x, y: el.y, x1: el.x1, y1: el.y1, x2: el.x2, y2: el.y2 });
          } else if (el.kind === 'stroke') {
            origPositions.set(el.id, { x: el.x, y: el.y, points: el.points.map((p) => ({ ...p })) });
          } else {
            origPositions.set(el.id, { x: el.x, y: el.y });
          }
        }
        dragRef.current = {
          kind: 'move',
          startWorld: pt,
          origPositions,
          moved: false,
          elementIds: Array.from(origPositions.keys()),
        };
      }
      return;
    }

    // Empty canvas click: start marquee select
    setEditingId(null);
    if (!e.shiftKey) setSelectedIds([]);
    const marquee: DragInteraction = { kind: 'marquee', startWorld: pt, currentWorld: pt };
    dragRef.current = marquee;
    setActiveDragPreview(marquee);
  };

  useEffect(() => {
    const onMove = (e: PointerEvent) => {
      const drag = dragRef.current;
      if (!drag) return;

      if (drag.kind === 'pan') {
        const dx = e.clientX - drag.startX;
        const dy = e.clientY - drag.startY;
        onUpdateBoardMeta({ viewport: { ...viewportRef.current, x: drag.origVx + dx, y: drag.origVy + dy } });
        return;
      }

      const pt = clientToWorld(e.clientX, e.clientY);

      if (drag.kind === 'marquee') {
        drag.currentWorld = pt;
        setActiveDragPreview({ ...drag });
        return;
      }

      if (drag.kind === 'stroke') {
        drag.points.push(pt);
        setActiveDragPreview({ ...drag, points: [...drag.points] });
        return;
      }

      if (drag.kind === 'create-box') {
        drag.currentWorld = pt;
        setActiveDragPreview({ ...drag });
        return;
      }

      if (drag.kind === 'create-arrow') {
        const exclude = new Set<string>(drag.startBinding ? [drag.startBinding.elementId] : []);
        const snap = drag.tool === 'arrow' ? findNearestAnchor(pt, elementsRef.current, exclude, 36) : null;
        drag.currentWorld = snap ? snap.point : pt;
        drag.endBinding = snap ? { elementId: snap.elementId, anchor: snap.anchor } : null;
        setActiveDragPreview({ ...drag });
        return;
      }

      if (drag.kind === 'move') {
        const overChat = isOverChatDropzone(e.clientX, e.clientY);
        onPointerDragOverChatChange(overChat);
        const dx = pt.x - drag.startWorld.x;
        const dy = pt.y - drag.startWorld.y;
        if (Math.hypot(dx, dy) > 2) drag.moved = true;
        if (!drag.moved) return;

        const next = elementsRef.current.map((el) => {
          const orig = drag.origPositions.get(el.id);
          if (!orig) return el;
          if (el.kind === 'arrow' || el.kind === 'line') {
            return {
              ...el,
              x1: (orig.x1 ?? el.x1) + dx,
              y1: (orig.y1 ?? el.y1) + dy,
              x2: (orig.x2 ?? el.x2) + dx,
              y2: (orig.y2 ?? el.y2) + dy,
            };
          }
          if (el.kind === 'stroke' && orig.points) {
            return {
              ...el,
              x: orig.x + dx,
              y: orig.y + dy,
              points: orig.points.map((p) => ({ x: p.x + dx, y: p.y + dy })),
            };
          }
          return {
            ...el,
            x: snapCoord(orig.x + dx, BOARD_GRID_SIZE, activeBoard.snapToGrid),
            y: snapCoord(orig.y + dy, BOARD_GRID_SIZE, activeBoard.snapToGrid),
          };
        });
        onPreviewElements(next);
        return;
      }

      if (drag.kind === 'resize') {
        const dx = pt.x - drag.startWorld.x;
        const dy = pt.y - drag.startWorld.y;
        let { x, y, width, height } = drag.orig;
        if (drag.handle.includes('e')) width = Math.max(40, drag.orig.width + dx);
        if (drag.handle.includes('s')) height = Math.max(32, drag.orig.height + dy);
        if (drag.handle.includes('w')) {
          const nw = Math.max(40, drag.orig.width - dx);
          x = drag.orig.x + (drag.orig.width - nw);
          width = nw;
        }
        if (drag.handle.includes('n')) {
          const nh = Math.max(32, drag.orig.height - dy);
          y = drag.orig.y + (drag.orig.height - nh);
          height = nh;
        }
        onPreviewElements(
          elementsRef.current.map((el) =>
            el.id === drag.elementId ? { ...el, x, y, width, height, updatedAt: Date.now() } : el
          )
        );
      }
    };

    const onUp = (e: PointerEvent) => {
      const drag = dragRef.current;
      dragRef.current = null;
      setActiveDragPreview(null);
      onPointerDragOverChatChange(false);
      if (!drag) return;

      const maxZ = elementsRef.current.reduce((m, el) => Math.max(m, el.zIndex || 0), 0);

      if (drag.kind === 'marquee') {
        const box = normalizeRect(drag.startWorld.x, drag.startWorld.y, drag.currentWorld.x, drag.currentWorld.y);
        if (box.width > 4 || box.height > 4) {
          setSelectedIds(selectElementsInMarquee(elementsRef.current, box));
        }
        return;
      }

      if (drag.kind === 'stroke') {
        if (drag.points.length >= 2) {
          const stroke = createStrokeElement(drag.points, {
            highlighter: drag.highlighter,
            style: drag.highlighter ? {} : { stroke: defaultStyle.stroke, strokeWidth: defaultStyle.strokeWidth },
            zIndex: maxZ + 1,
          });
          onCommitElements([...elementsRef.current, stroke]);
        }
        return;
      }

      if (drag.kind === 'create-box') {
        const box = normalizeRect(drag.startWorld.x, drag.startWorld.y, drag.currentWorld.x, drag.currentWorld.y);
        const w = box.width < 12 ? (drag.tool === 'frame' ? 420 : 176) : box.width;
        const h = box.height < 12 ? (drag.tool === 'frame' ? 280 : 84) : box.height;
        const x = box.width < 12 ? drag.startWorld.x - w / 2 : box.x;
        const y = box.height < 12 ? drag.startWorld.y - h / 2 : box.y;
        const el =
          drag.tool === 'frame'
            ? createFrameElement(x, y, w, h, 'New Frame', 0)
            : createShapeElement(activeShape, x, y, w, h, '', defaultStyle, maxZ + 1);
        onCommitElements([...elementsRef.current, el]);
        setSelectedIds([el.id]);
        if (drag.tool === 'shape') setEditingId(el.id);
        setActiveTool('select');
        return;
      }

      if (drag.kind === 'create-arrow') {
        if (Math.hypot(drag.currentWorld.x - drag.startWorld.x, drag.currentWorld.y - drag.startWorld.y) > 12) {
          const arr = createArrowElement(
            drag.startWorld.x,
            drag.startWorld.y,
            drag.currentWorld.x,
            drag.currentWorld.y,
            {
              kind: drag.tool,
              routing: drag.tool === 'line' ? 'straight' : defaultRouting,
              startBinding: drag.startBinding,
              endBinding: drag.endBinding,
              style: {
                stroke: defaultStyle.stroke,
                strokeWidth: defaultStyle.strokeWidth,
                strokeStyle: defaultStyle.strokeStyle,
              },
              zIndex: maxZ + 2,
            }
          );
          onCommitElements([...elementsRef.current, arr]);
          setSelectedIds([arr.id]);
        }
        setActiveTool('select');
        return;
      }

      if (drag.kind === 'move' && drag.moved) {
        if (isOverChatDropzone(e.clientX, e.clientY)) {
          // Restore element positions cleanly and attach references to chat composer
          const restored = elementsRef.current.map((el) => {
            const orig = drag.origPositions.get(el.id);
            if (!orig) return el;
            if (el.kind === 'arrow' || el.kind === 'line') {
              return { ...el, x: orig.x, y: orig.y, x1: orig.x1 ?? el.x1, y1: orig.y1 ?? el.y1, x2: orig.x2 ?? el.x2, y2: orig.y2 ?? el.y2 };
            }
            if (el.kind === 'stroke' && orig.points) {
              return { ...el, x: orig.x, y: orig.y, points: orig.points };
            }
            return { ...el, x: orig.x, y: orig.y };
          });
          onPreviewElements(restored);
          handleSendElementsToChat(drag.elementIds);
          return;
        }
        onCommitElements(elementsRef.current);
        return;
      }

      if (drag.kind === 'resize') {
        onCommitElements(elementsRef.current);
      }
    };

    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    return () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
    };
  }, [
    clientToWorld,
    activeBoard.snapToGrid,
    activeShape,
    defaultStyle,
    defaultRouting,
    onCommitElements,
    onPreviewElements,
    onUpdateBoardMeta,
    onPointerDragOverChatChange,
    handleSendElementsToChat,
  ]);

  const handleWheel = (e: React.WheelEvent<HTMLDivElement>) => {
    if ((e.target as HTMLElement).closest('[data-board-chrome="true"]')) return;
    e.preventDefault();
    const rect = containerRef.current?.getBoundingClientRect();
    if (!rect) return;
    if (e.ctrlKey || e.metaKey || Math.abs(e.deltaY) > 0) {
      const factor = e.deltaY < 0 ? 1.09 : 0.92;
      const nextVp = zoomBoardAtPoint(viewport, viewport.zoom * factor, e.clientX - rect.left, e.clientY - rect.top);
      onUpdateBoardMeta({ viewport: nextVp });
    }
  };

  const handleFitAll = () => {
    const b = getSelectionBounds(activeBoard.elements, activeBoard.elements);
    if (!b) {
      onUpdateBoardMeta({ viewport: { x: 0, y: 0, zoom: 1 } });
      return;
    }
    const usableW = size.width >= 1024 ? Math.max(420, size.width - 340) : size.width;
    onUpdateBoardMeta({ viewport: fitBoundsToViewport(b, usableW, size.height, 92) });
  };

  const handleInsertBlueprint = (bp: BoardBlueprintId) => {
    const existing = getSelectionBounds(activeBoard.elements, activeBoard.elements);
    const ox = existing ? existing.x : 96;
    const oy = existing ? existing.y + existing.height + 120 : 120;
    const built = createBlueprintElements(bp, ox, oy);
    const next = [...activeBoard.elements, ...built];
    onCommitElements(next);
    const b = getSelectionBounds(built, next);
    if (b) {
      const usableW = size.width >= 1024 ? Math.max(420, size.width - 340) : size.width;
      onUpdateBoardMeta({ viewport: fitBoundsToViewport(b, usableW, size.height, 92) });
    }
  };

  const handleAddBrowserFrame = () => {
    const center = screenToWorld(size.width * 0.44, size.height * 0.48, viewport);
    const maxZ = activeBoard.elements.reduce((m, e) => Math.max(m, e.zIndex || 0), 0);
    const brw = createBrowserElement(
      center.x - 280,
      center.y - 210,
      initialBrowserStartUrl || 'https://example.com',
      scopedChannelTitle ? `${scopedChannelTitle} Browser` : 'Shared Browser',
      maxZ + 1,
      initialBrowserSessionId
    );
    onCommitElements([...activeBoard.elements, brw]);
    setSelectedIds([brw.id]);
  };

  const handleStartResize = (e: React.PointerEvent, el: BoardElement, handle: 'nw' | 'n' | 'ne' | 'e' | 'se' | 's' | 'sw' | 'w') => {
    e.stopPropagation();
    const b = getElementBounds(el, elementsRef.current);
    dragRef.current = {
      kind: 'resize',
      elementId: el.id,
      handle,
      startWorld: clientToWorld(e.clientX, e.clientY),
      orig: b,
    };
  };

  const handleHeaderMoveElement = (e: React.PointerEvent, el: BoardElement) => {
    if (el.locked) return;
    e.stopPropagation();
    const pt = clientToWorld(e.clientX, e.clientY);
    setSelectedIds([el.id]);
    const origPositions = new Map([[el.id, { x: el.x, y: el.y }]]);
    dragRef.current = {
      kind: 'move',
      startWorld: pt,
      origPositions,
      moved: false,
      elementIds: [el.id],
    };
  };

  const cursorClass =
    activeTool === 'hand' || spacePressed
      ? 'cursor-grab active:cursor-grabbing'
      : activeTool === 'select'
        ? 'cursor-default'
        : activeTool === 'eraser'
          ? 'cursor-cell'
          : 'cursor-crosshair';

  const gridSizePx = BOARD_GRID_SIZE * viewport.zoom;
  const selBounds = selectedElements.length > 0 ? getSelectionBounds(selectedElements, activeBoard.elements) : null;

  return (
    <div
      ref={containerRef}
      data-testid="agora-collaborate-canvas"
      onPointerDown={handleCanvasPointerDown}
      onWheel={handleWheel}
      className={`relative h-full w-full overflow-hidden select-none bg-[#070b15] ${cursorClass}`}
      style={
        activeBoard.gridVisible
          ? {
              backgroundImage: `radial-gradient(rgba(226, 232, 240, 0.16) ${Math.max(1, viewport.zoom * 1.1)}px, transparent ${Math.max(1, viewport.zoom * 1.1)}px)`,
              backgroundSize: `${gridSizePx}px ${gridSizePx}px`,
              backgroundPosition: `${viewport.x % gridSizePx}px ${viewport.y % gridSizePx}px`,
            }
          : undefined
      }
    >
      {/* Hidden JSON importer */}
      <input
        ref={fileInputRef}
        type="file"
        accept="application/json"
        className="hidden"
        onChange={(e) => {
          const file = e.target.files?.[0];
          if (!file) return;
          void file.text().then((txt) => onImportBoardJson(txt));
          e.target.value = '';
        }}
      />

      {/* World Coordinate Layer */}
      <div
        className="pointer-events-none absolute inset-0 z-0 origin-top-left"
        style={{
          transform: `translate(${viewport.x}px, ${viewport.y}px) scale(${viewport.zoom})`,
        }}
      >
        {/* Frames */}
        {sortedElements
          .filter((el): el is BoardFrameElement => el.kind === 'frame')
          .map((frame) => {
            const isSel = selectedIds.includes(frame.id);
            const isHighlighted = highlightedId === frame.id;
            return (
              <div
                key={frame.id}
                data-board-element={frame.id}
                style={{
                  left: `${frame.x}px`,
                  top: `${frame.y}px`,
                  width: `${frame.width}px`,
                  height: `${frame.height}px`,
                  backgroundColor: frame.style.fill,
                  borderColor: isSel || isHighlighted ? '#38BDF8' : frame.style.stroke,
                  borderStyle: frame.style.strokeStyle,
                  borderWidth: `${Math.max(1, frame.style.strokeWidth)}px`,
                }}
                className={`pointer-events-none absolute rounded-xl transition-shadow ${
                  isHighlighted ? 'ring-4 ring-sky-400/50' : ''
                }`}
              >
                <div className="pointer-events-auto absolute -top-6 left-1 flex items-center gap-1.5">
                  {editingId === frame.id ? (
                    <input
                      autoFocus
                      value={frame.title}
                      onChange={(e) => handleUpdateElement(frame.id, { title: e.target.value }, false)}
                      onBlur={() => {
                        setEditingId(null);
                        onCommitElements(elementsRef.current);
                      }}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' || e.key === 'Escape') {
                          setEditingId(null);
                          onCommitElements(elementsRef.current);
                        }
                      }}
                      className="rounded bg-[#0b1020] px-1.5 py-0.5 text-xs text-white border border-sky-400/60 focus:outline-none"
                    />
                  ) : (
                    <button
                      type="button"
                      onDoubleClick={(e) => {
                        e.stopPropagation();
                        setEditingId(frame.id);
                      }}
                      onPointerDown={(e) => handleHeaderMoveElement(e, frame)}
                      className="cursor-grab text-[11px] font-medium tracking-wide text-white/65 hover:text-white"
                    >
                      {frame.title || 'Frame'}
                    </button>
                  )}
                </div>
              </div>
            );
          })}

        {/* Shapes */}
        {sortedElements
          .filter((el): el is BoardShapeElement => el.kind === 'shape')
          .map((el) => {
            const isSel = selectedIds.includes(el.id);
            const isEditing = editingId === el.id;
            const isHighlighted = highlightedId === el.id;
            const showAnchors = activeTool === 'arrow' || hoveredConnectId === el.id || isSel;
            return (
              <div
                key={el.id}
                data-board-element={el.id}
                onPointerEnter={() => setHoveredConnectId(el.id)}
                onPointerLeave={() => setHoveredConnectId((prev) => (prev === el.id ? null : prev))}
                onDoubleClick={(e) => {
                  e.stopPropagation();
                  setSelectedIds([el.id]);
                  setEditingId(el.id);
                }}
                style={{
                  left: `${el.x}px`,
                  top: `${el.y}px`,
                  width: `${el.width}px`,
                  height: `${el.height}px`,
                  zIndex: el.zIndex,
                }}
                className={`pointer-events-auto absolute ${isHighlighted ? 'ring-4 ring-sky-400/60 rounded-lg' : ''}`}
              >
                <ShapeSvgGeometry
                  elementId={el.id}
                  shape={el.shape}
                  width={el.width}
                  height={el.height}
                  style={el.style}
                />

                {/* Shape text label */}
                <div className="absolute inset-0 flex items-center justify-center p-2.5">
                  {isEditing ? (
                    <textarea
                      autoFocus
                      value={el.text}
                      onChange={(e) => handleUpdateElement(el.id, { text: e.target.value }, false)}
                      onBlur={() => {
                        setEditingId(null);
                        onCommitElements(elementsRef.current);
                      }}
                      onKeyDown={(e) => {
                        if (e.key === 'Escape') {
                          setEditingId(null);
                          onCommitElements(elementsRef.current);
                        }
                      }}
                      style={{ fontSize: `${el.style.fontSize}px`, textAlign: el.style.textAlign }}
                      className="w-full h-full resize-none bg-transparent text-white/95 focus:outline-none leading-snug"
                    />
                  ) : (
                    <span
                      style={{ fontSize: `${el.style.fontSize}px`, textAlign: el.style.textAlign }}
                      className="pointer-events-none whitespace-pre-wrap break-words font-medium text-white/92 leading-snug"
                    >
                      {el.text}
                    </span>
                  )}
                </div>

                {/* Selection outline + resize handles */}
                {isSel && !isEditing && (
                  <>
                    <div className="pointer-events-none absolute -inset-1 rounded border border-sky-400/80" />
                    {(['nw', 'ne', 'se', 'sw'] as const).map((h) => (
                      <button
                        key={h}
                        type="button"
                        aria-label={`Resize ${h}`}
                        onPointerDown={(e) => handleStartResize(e, el, h)}
                        className={`absolute h-2.5 w-2.5 rounded-full bg-[#0b1020] border border-sky-400 ${
                          h === 'nw' ? '-top-2 -left-2 cursor-nwse-resize' :
                          h === 'ne' ? '-top-2 -right-2 cursor-nesw-resize' :
                          h === 'se' ? '-bottom-2 -right-2 cursor-nwse-resize' :
                          '-bottom-2 -left-2 cursor-nesw-resize'
                        }`}
                      />
                    ))}
                  </>
                )}

                {/* Cardinal connector anchor dots */}
                {showAnchors && (
                  (['top', 'right', 'bottom', 'left'] as BoardAnchorSide[]).map((anchor) => (
                    <button
                      key={anchor}
                      type="button"
                      title="Drag to connect arrow"
                      aria-label={`Connect from ${anchor}`}
                      onPointerDown={(e) => handleStartAnchorArrow(e, el.id, anchor)}
                      className={`absolute h-2.5 w-2.5 rounded-full border border-sky-300 bg-[#0b1020] hover:bg-sky-400 transition-colors cursor-crosshair ${
                        anchor === 'top' ? '-top-1.5 left-1/2 -translate-x-1/2' :
                        anchor === 'bottom' ? '-bottom-1.5 left-1/2 -translate-x-1/2' :
                        anchor === 'left' ? '-left-1.5 top-1/2 -translate-y-1/2' :
                        '-right-1.5 top-1/2 -translate-y-1/2'
                      }`}
                    />
                  ))
                )}
              </div>
            );
          })}

        {/* Sticky Notes */}
        {sortedElements
          .filter((el): el is BoardStickyElement => el.kind === 'sticky')
          .map((el) => {
            const isSel = selectedIds.includes(el.id);
            const isEditing = editingId === el.id;
            const isHighlighted = highlightedId === el.id;
            const tone = BOARD_STICKY_TONES.find((t) => t.label === el.colorTone) || BOARD_STICKY_TONES[0];
            return (
              <div
                key={el.id}
                data-board-element={el.id}
                onDoubleClick={(e) => {
                  e.stopPropagation();
                  setSelectedIds([el.id]);
                  setEditingId(el.id);
                }}
                style={{
                  left: `${el.x}px`,
                  top: `${el.y}px`,
                  width: `${el.width}px`,
                  height: `${el.height}px`,
                  zIndex: el.zIndex,
                  backgroundColor: el.style.fill || tone.bg,
                  borderColor: isSel || isHighlighted ? '#38BDF8' : el.style.stroke || tone.border,
                  color: tone.text,
                  clipPath: 'polygon(0 0, calc(100% - 14px) 0, 100% 14px, 100% 100%, 0 100%)',
                }}
                className={`pointer-events-auto absolute flex flex-col border backdrop-blur-sm p-3 ${
                  isHighlighted ? 'ring-4 ring-sky-400/50' : ''
                }`}
              >
                <div
                  aria-hidden="true"
                  className="pointer-events-none absolute top-0 right-0 h-[14px] w-[14px]"
                  style={{ background: 'linear-gradient(225deg, rgba(255,255,255,0.06) 50%, rgba(255,255,255,0.22) 50%)' }}
                />
                {isEditing ? (
                  <textarea
                    autoFocus
                    value={el.text}
                    placeholder="Write note…"
                    onChange={(e) => handleUpdateElement(el.id, { text: e.target.value }, false)}
                    onBlur={() => {
                      setEditingId(null);
                      onCommitElements(elementsRef.current);
                    }}
                    className="flex-1 w-full resize-none bg-transparent text-[13px] leading-relaxed focus:outline-none placeholder:text-white/35"
                  />
                ) : (
                  <div className="flex-1 overflow-hidden whitespace-pre-wrap break-words text-[13px] leading-relaxed">
                    {el.text || <span className="opacity-45">Double-click to write…</span>}
                  </div>
                )}
                {isSel && (
                  <button
                    type="button"
                    aria-label="Resize sticky note"
                    onPointerDown={(e) => handleStartResize(e, el, 'se')}
                    className="absolute bottom-1 right-1 h-4 w-4 cursor-nwse-resize text-white/45 hover:text-white"
                  >
                    <svg viewBox="0 0 12 12" className="w-3 h-3" fill="none">
                      <path d="M10 4L4 10M10 8L8 10" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
                    </svg>
                  </button>
                )}
              </div>
            );
          })}

        {/* Text Elements */}
        {sortedElements
          .filter((el): el is BoardTextElement => el.kind === 'text')
          .map((el) => {
            const isSel = selectedIds.includes(el.id);
            const isEditing = editingId === el.id;
            return (
              <div
                key={el.id}
                data-board-element={el.id}
                onDoubleClick={(e) => {
                  e.stopPropagation();
                  setSelectedIds([el.id]);
                  setEditingId(el.id);
                }}
                style={{
                  left: `${el.x}px`,
                  top: `${el.y}px`,
                  minWidth: `${el.width}px`,
                  zIndex: el.zIndex,
                }}
                className={`pointer-events-auto absolute ${isSel ? 'outline outline-1 outline-sky-400/75 rounded' : ''}`}
              >
                {isEditing ? (
                  <input
                    autoFocus
                    value={el.text}
                    onChange={(e) => handleUpdateElement(el.id, { text: e.target.value }, false)}
                    onBlur={() => {
                      setEditingId(null);
                      onCommitElements(elementsRef.current);
                    }}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === 'Escape') {
                        setEditingId(null);
                        onCommitElements(elementsRef.current);
                      }
                    }}
                    style={{ color: el.style.stroke, fontSize: `${el.style.fontSize}px` }}
                    className="w-full bg-[#080d19]/80 px-1.5 py-0.5 rounded focus:outline-none"
                  />
                ) : (
                  <div
                    style={{ color: el.style.stroke, fontSize: `${el.style.fontSize}px` }}
                    className="whitespace-pre-wrap px-1.5 py-0.5 font-medium"
                  >
                    {el.text || 'Text'}
                  </div>
                )}
              </div>
            );
          })}

        {/* Embedded Browser Nodes */}
        {sortedElements
          .filter((el): el is BoardBrowserElement => el.kind === 'browser')
          .map((el) => (
            <AgoraBrowserNode
              key={el.id}
              element={el}
              selected={selectedIds.includes(el.id)}
              refreshTick={refreshTick}
              scopedWorkerId={scopedWorkerId}
              scopedChannelTitle={scopedChannelTitle}
              initialBrowserSessionId={initialBrowserSessionId}
              initialBrowserAutoLive={initialBrowserAutoLive}
              initialBrowserProviderSessionId={initialBrowserProviderSessionId}
              initialBrowserStartUrl={initialBrowserStartUrl}
              onSelect={() => setSelectedIds([el.id])}
              onHeaderPointerDown={(e) => handleHeaderMoveElement(e, el)}
              onResizePointerDown={(e) => handleStartResize(e, el, 'se')}
              onUpdate={(patch) => handleUpdateElement(el.id, patch, true)}
              onDelete={() => onCommitElements(elementsRef.current.filter((x) => x.id !== el.id))}
              onSendToChat={() => handleSendElementsToChat([el.id])}
              onDragToChatStart={(e) => startDragToChatPayload(e, [el.id])}
              onSessionCountChange={onSessionCountChange}
            />
          ))}

        {/* SVG Layer: Arrows, Lines, Freehand Strokes, Live Drafts (sits below embedded Browser nodes at z-18) */}
        <svg className="pointer-events-none absolute left-0 top-0 overflow-visible" width="1" height="1" style={{ zIndex: 12 }}>
          {sortedElements
            .filter((el): el is BoardArrowElement => el.kind === 'arrow' || el.kind === 'line')
            .map((el) => {
              const pts = resolveArrowEndpoints(el, activeBoard.elements);
              const { d, labelX, labelY } = computeArrowSvgPath(
                pts.x1,
                pts.y1,
                pts.x2,
                pts.y2,
                el.routing,
                pts.startAnchor,
                pts.endAnchor
              );
              const isSel = selectedIds.includes(el.id);
              const color = isSel ? '#38BDF8' : el.style.stroke || '#CBD5E1';
              const markerPrefix = `mk-${el.id}`;
              return (
                <g key={el.id}>
                  <defs>
                    <ArrowHeadMarkers idPrefix={markerPrefix} color={color} />
                  </defs>
                  <path
                    d={d}
                    fill="none"
                    stroke={color}
                    strokeWidth={isSel ? el.style.strokeWidth + 1 : el.style.strokeWidth}
                    strokeDasharray={strokeDashArray(el.style.strokeStyle, el.style.strokeWidth)}
                    strokeLinecap="round"
                    markerStart={resolveMarkerUrl(markerPrefix, el.startHead)}
                    markerEnd={resolveMarkerUrl(markerPrefix, el.endHead)}
                  />
                  {el.label && (
                    <g transform={`translate(${labelX}, ${labelY})`}>
                      <rect
                        x={-Math.max(24, el.label.length * 3.8 + 10)}
                        y={-11}
                        width={Math.max(48, el.label.length * 7.6 + 20)}
                        height={22}
                        rx={6}
                        fill="#090f1d"
                        stroke="rgba(255,255,255,0.16)"
                        strokeWidth={1}
                      />
                      <text
                        textAnchor="middle"
                        dominantBaseline="central"
                        fill="#E2E8F0"
                        fontSize="11"
                        fontFamily="Plus Jakarta Sans, sans-serif"
                      >
                        {el.label}
                      </text>
                    </g>
                  )}
                </g>
              );
            })}

          {sortedElements
            .filter((el) => el.kind === 'stroke')
            .map((el) => (
              <path
                key={el.id}
                d={smoothStrokePath(el.points)}
                fill="none"
                stroke={selectedIds.includes(el.id) ? '#38BDF8' : el.style.stroke}
                strokeWidth={el.style.strokeWidth}
                opacity={el.style.opacity}
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            ))}

          {/* Active creation previews */}
          {activeDragPreview?.kind === 'stroke' && (
            <path
              d={smoothStrokePath(activeDragPreview.points)}
              fill="none"
              stroke={activeDragPreview.highlighter ? '#FBBF24' : defaultStyle.stroke}
              strokeWidth={activeDragPreview.highlighter ? 14 : defaultStyle.strokeWidth}
              opacity={activeDragPreview.highlighter ? 0.35 : 1}
              strokeLinecap="round"
            />
          )}

          {activeDragPreview?.kind === 'create-arrow' && (() => {
            const { d } = computeArrowSvgPath(
              activeDragPreview.startWorld.x,
              activeDragPreview.startWorld.y,
              activeDragPreview.currentWorld.x,
              activeDragPreview.currentWorld.y,
              activeDragPreview.tool === 'line' ? 'straight' : defaultRouting
            );
            return (
              <path
                d={d}
                fill="none"
                stroke="#38BDF8"
                strokeWidth={2}
                strokeDasharray="6 5"
                strokeLinecap="round"
              />
            );
          })()}

          {activeDragPreview?.kind === 'create-box' && (() => {
            const r = normalizeRect(
              activeDragPreview.startWorld.x,
              activeDragPreview.startWorld.y,
              activeDragPreview.currentWorld.x,
              activeDragPreview.currentWorld.y
            );
            return (
              <rect
                x={r.x}
                y={r.y}
                width={r.width}
                height={r.height}
                rx={activeDragPreview.tool === 'frame' ? 12 : 10}
                fill="rgba(56, 189, 248, 0.08)"
                stroke="#38BDF8"
                strokeWidth={1.5}
                strokeDasharray="5 4"
              />
            );
          })()}

          {activeDragPreview?.kind === 'marquee' && (() => {
            const r = normalizeRect(
              activeDragPreview.startWorld.x,
              activeDragPreview.startWorld.y,
              activeDragPreview.currentWorld.x,
              activeDragPreview.currentWorld.y
            );
            return (
              <rect
                x={r.x}
                y={r.y}
                width={r.width}
                height={r.height}
                fill="rgba(56, 189, 248, 0.12)"
                stroke="#38BDF8"
                strokeWidth={1 / viewport.zoom}
              />
            );
          })()}
        </svg>

        {/* Floating Drag-to-Chat Selection Pill */}
        {selBounds && selectedIds.length > 0 && !editingId && (
          <div
            data-board-chrome="true"
            style={{
              left: `${selBounds.x}px`,
              top: `${selBounds.y - 42 / viewport.zoom}px`,
              transform: `scale(${1 / viewport.zoom})`,
              transformOrigin: 'left bottom',
            }}
            className="pointer-events-auto absolute z-40 flex items-center gap-1 rounded-lg border border-sky-400/40 bg-[#080d19]/92 px-2 py-1 text-[11px] text-sky-100 backdrop-blur-md shadow-lg whitespace-nowrap"
          >
            <span
              draggable
              onDragStart={(e) => startDragToChatPayload(e, selectedIds)}
              title="Drag directly into the chat composer"
              className="inline-flex items-center gap-1 cursor-grab active:cursor-grabbing text-sky-200 hover:text-white pr-1"
            >
              <GripVertical className="w-3 h-3" />
              <span>Drag to chat</span>
            </span>
            <span className="h-3.5 w-px bg-white/15" aria-hidden="true" />
            <button
              type="button"
              onClick={() => handleSendElementsToChat(selectedIds)}
              className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 hover:bg-sky-400/20 cursor-pointer"
            >
              <MessageSquarePlus className="w-3 h-3" />
              <span>Attach ({selectedIds.length})</span>
            </button>
          </div>
        )}
      </div>

      {/* Empty Board Blueprint Onboarding */}
      {activeBoard.elements.length === 0 && (
        <div
          data-board-chrome="true"
          className="pointer-events-none absolute inset-0 flex items-center justify-center p-6 sm:pl-20 lg:pr-[356px] pb-16 sm:pb-6"
        >
          <div className="pointer-events-auto max-w-md w-full rounded-xl border border-white/[0.10] bg-[#080d19]/72 p-5 text-center backdrop-blur-xl shadow-[0_18px_50px_rgba(0,0,0,0.45)]">
            <div className="mx-auto mb-2.5 flex h-10 w-10 items-center justify-center rounded-lg bg-white/[0.06] text-sky-300">
              <LayoutTemplate className="w-5 h-5" />
            </div>
            <h3 className="text-sm font-semibold text-white/92">
              Start planning on {activeBoard.name}
            </h3>
            <p className="mt-1 text-xs text-white/52 leading-relaxed">
              Draw freely with shapes, arrows, notes, or drop a live browser onto the board. Drag elements into the mini chat widget to let <span className="text-indigo-300">@model</span> agents read, edit, or build complete flowcharts.
            </p>
            <div className="mt-4 flex flex-wrap items-center justify-center gap-2">
              <button
                type="button"
                onClick={() => handleInsertBlueprint('architecture')}
                className="rounded-lg border border-white/[0.12] bg-white/[0.06] hover:bg-white/[0.11] px-3 py-1.5 text-xs text-white/88 transition-colors cursor-pointer"
              >
                System Map
              </button>
              <button
                type="button"
                onClick={() => handleInsertBlueprint('agent-flow')}
                className="rounded-lg border border-white/[0.12] bg-white/[0.06] hover:bg-white/[0.11] px-3 py-1.5 text-xs text-white/88 transition-colors cursor-pointer"
              >
                Agent Flowchart
              </button>
              <button
                type="button"
                onClick={() => handleInsertBlueprint('mind-map')}
                className="rounded-lg border border-white/[0.12] bg-white/[0.06] hover:bg-white/[0.11] px-3 py-1.5 text-xs text-white/88 transition-colors cursor-pointer"
              >
                Mind Map
              </button>
              <button
                type="button"
                onClick={handleAddBrowserFrame}
                data-testid="agora-empty-add-browser"
                className="inline-flex items-center gap-1.5 rounded-lg border border-sky-400/35 bg-sky-400/14 hover:bg-sky-400/22 px-3 py-1.5 text-xs font-medium text-sky-100 transition-colors cursor-pointer"
              >
                <Globe className="w-3.5 h-3.5" />
                Add Browser
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Top Board Switcher Bar */}
      <div className="pointer-events-none absolute inset-x-0 top-0 z-20">
        <AgoraBoardTopBar
          boards={boards}
          activeBoard={activeBoard}
          canUndo={canUndo}
          canRedo={canRedo}
          onSelectBoard={onSelectBoard}
          onCreateBoard={onCreateBoard}
          onRenameBoard={onRenameBoard}
          onDuplicateBoard={onDuplicateBoard}
          onDeleteBoard={onDeleteBoard}
          onInsertBlueprint={handleInsertBlueprint}
          onUndo={onUndo}
          onRedo={onRedo}
          onExportSvg={() =>
            downloadTextFile(`${activeBoard.name.replace(/\s+/g, '_')}.svg`, exportBoardToSvg(activeBoard), 'image/svg+xml')
          }
          onExportJson={() =>
            downloadTextFile(`${activeBoard.name.replace(/\s+/g, '_')}.json`, JSON.stringify(activeBoard, null, 2), 'application/json')
          }
          onImportJson={() => fileInputRef.current?.click()}
          onToggleLayers={() => setLayersOpen((v) => !v)}
          layersOpen={layersOpen}
        />
      </div>

      {/* Contextual Style Inspector (appears for vector/shape/sticky/text selection or drawing tools, never covers Browser frames) */}
      {((selectedIds.length > 0 && primarySelected?.kind !== 'browser') ||
        activeTool === 'shape' ||
        activeTool === 'arrow' ||
        activeTool === 'draw') && (
        <div className="pointer-events-none absolute left-16 top-16 z-30 hidden sm:block">
          <AgoraBoardStyleInspector
            style={inspectorStyle}
            routing={inspectorRouting}
            locked={primarySelected?.locked}
            selectionCount={selectedIds.length}
            onChangeStyle={handleStyleChange}
            onChangeRouting={inspectorRouting ? handleRoutingChange : undefined}
            onDuplicate={handleDuplicateSelected}
            onDelete={handleDeleteSelected}
            onToggleLock={handleToggleLock}
            onSendToChat={() => handleSendElementsToChat(selectedIds)}
          />
        </div>
      )}

      {/* Elements Drawer (right side below top bar, draggable items into chat!) */}
      {layersOpen && (
        <aside
          data-board-chrome="true"
          className="pointer-events-auto absolute right-3 top-16 z-20 flex w-64 max-h-[52vh] flex-col rounded-xl border border-white/[0.12] bg-[#080d19]/90 backdrop-blur-md shadow-2xl overflow-hidden"
        >
          <div className="flex items-center justify-between border-b border-white/[0.08] px-3 py-2">
            <span className="text-[11px] font-semibold uppercase tracking-wider text-white/75">
              Elements ({activeBoard.elements.length})
            </span>
            <button
              type="button"
              onClick={() => setLayersOpen(false)}
              aria-label="Close elements panel"
              className="text-white/45 hover:text-white cursor-pointer"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
          <div className="flex-1 overflow-y-auto p-1.5 space-y-0.5">
            {activeBoard.elements.length === 0 ? (
              <p className="p-3 text-center text-[11px] text-white/40">No elements on this board yet.</p>
            ) : (
              [...sortedElements].reverse().map((el) => {
                const Icon = getElementIcon(el.kind);
                const isSel = selectedIds.includes(el.id);
                return (
                  <div
                    key={el.id}
                    draggable
                    onDragStart={(e) => startDragToChatPayload(e, [el.id])}
                    className={`flex items-center gap-1.5 rounded-md px-2 py-1.5 text-xs transition-colors cursor-grab active:cursor-grabbing ${
                      isSel ? 'bg-sky-400/18 text-white' : 'text-white/75 hover:bg-white/[0.06]'
                    }`}
                  >
                    <GripVertical className="w-3 h-3 text-white/30 shrink-0" />
                    <Icon className="w-3.5 h-3.5 shrink-0 opacity-75" />
                    <button
                      type="button"
                      onClick={() => {
                        const b = getElementBounds(el, activeBoard.elements);
                        onUpdateBoardMeta({ viewport: fitBoundsToViewport(b, size.width, size.height, 140) });
                        setSelectedIds([el.id]);
                      }}
                      className="min-w-0 flex-1 truncate text-left cursor-pointer"
                    >
                      {getElementDisplayTitle(el)}
                    </button>
                    <button
                      type="button"
                      title="Reference in chat"
                      aria-label={`Reference ${getElementDisplayTitle(el)} in chat`}
                      onClick={() => handleSendElementsToChat([el.id])}
                      className="text-white/40 hover:text-sky-200 cursor-pointer"
                    >
                      <MessageSquarePlus className="w-3.5 h-3.5" />
                    </button>
                    <button
                      type="button"
                      title="Delete element"
                      aria-label={`Delete ${getElementDisplayTitle(el)}`}
                      onClick={() => onCommitElements(elementsRef.current.filter((x) => x.id !== el.id))}
                      className="text-white/35 hover:text-rose-300 cursor-pointer"
                    >
                      <Trash2 className="w-3 h-3" />
                    </button>
                  </div>
                );
              })
            )}
          </div>
        </aside>
      )}

      {/* Tool Dock: Vertical Left Rail on desktop, Horizontal Bottom Bar on mobile */}
      <div className="pointer-events-none absolute bottom-14 left-1/2 -translate-x-1/2 sm:bottom-auto sm:left-3 sm:top-1/2 sm:-translate-x-0 sm:-translate-y-1/2 z-20">
        <AgoraBoardToolDock
          activeTool={activeTool}
          activeShape={activeShape}
          onSelectTool={setActiveTool}
          onSelectShape={setActiveShape}
        />
      </div>

      {/* Bottom Left Zoom / Grid / Minimap Bar */}
      <div className="pointer-events-none absolute bottom-4 left-3 z-20 flex flex-col items-start gap-2">
        {minimapOpen && (
          <div
            data-board-chrome="true"
            className="pointer-events-auto w-44 h-28 rounded-lg border border-white/[0.12] bg-[#080d19]/90 p-1.5 backdrop-blur-md shadow-xl"
          >
            {(() => {
              const allB = getSelectionBounds(activeBoard.elements, activeBoard.elements) || {
                x: -200,
                y: -150,
                width: 1200,
                height: 800,
              };
              const pad = 120;
              const minX = allB.x - pad;
              const minY = allB.y - pad;
              const vw = Math.max(400, allB.width + pad * 2);
              const vh = Math.max(300, allB.height + pad * 2);
              const cam = screenToWorld(0, 0, viewport);
              const camW = size.width / viewport.zoom;
              const camH = size.height / viewport.zoom;
              return (
                <svg viewBox={`${minX} ${minY} ${vw} ${vh}`} className="w-full h-full">
                  {activeBoard.elements.map((el) => {
                    if (el.kind === 'stroke' || el.kind === 'arrow' || el.kind === 'line') return null;
                    return (
                      <rect
                        key={el.id}
                        x={el.x}
                        y={el.y}
                        width={Math.max(12, el.width)}
                        height={Math.max(10, el.height)}
                        rx={4}
                        fill={el.kind === 'browser' ? 'rgba(56,189,248,0.45)' : 'rgba(226,232,240,0.3)'}
                      />
                    );
                  })}
                  <rect
                    x={cam.x}
                    y={cam.y}
                    width={camW}
                    height={camH}
                    fill="none"
                    stroke="#38BDF8"
                    strokeWidth={Math.max(6, vw / 65)}
                  />
                </svg>
              );
            })()}
          </div>
        )}

        <AgoraBoardZoomControls
          zoom={viewport.zoom}
          gridVisible={activeBoard.gridVisible}
          minimapOpen={minimapOpen}
          onZoomIn={() => onUpdateBoardMeta({ viewport: zoomBoardAtPoint(viewport, viewport.zoom * 1.15, size.width / 2, size.height / 2) })}
          onZoomOut={() => onUpdateBoardMeta({ viewport: zoomBoardAtPoint(viewport, viewport.zoom * 0.87, size.width / 2, size.height / 2) })}
          onZoomReset={() => onUpdateBoardMeta({ viewport: { x: 0, y: 0, zoom: 1 } })}
          onFitAll={handleFitAll}
          onToggleGrid={() => onUpdateBoardMeta({ gridVisible: !activeBoard.gridVisible })}
          onToggleMinimap={() => setMinimapOpen((v) => !v)}
        />
      </div>
    </div>
  );
}
