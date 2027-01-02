import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { ActiveTab, StickyNoteItem } from '../types/substrate';
import { useATAXTheme } from '../theme/ATAXTheme';
import { resolveConstellationThemeSkin } from '../utils/constellationThemes';
import { isEventOwnedByLayer, LAYER_ATTR, LAYER_KIND_ATTR } from '../utils/uiLayerIsolation';
import {
  createStickyNote,
  flushVisualStateSync,
  loadStickyNotes,
  markStickyNoteDeleted,
  pullVisualStateFromServer,
  saveStickyNotes,
} from '../utils/graphAnnotations';
import {
  createHistory,
  createStarterMasterStickyNotes,
  getStickyNoteMarkdown,
  hitTestCanvasElement,
  loadMasterElements,
  loadMasterPreferences,
  loadMasterViewport,
  MASTER_INK_SWATCHES,
  MASTER_SCOPE_KEY,
  MONOCHROME_STICKY_TINTS,
  normalizeRectBounds,
  pointsToSvgPath,
  pushHistory,
  redoHistory,
  resolveMonochromeStickyTint,
  saveMasterElements,
  saveMasterPreferences,
  saveMasterViewport,
  screenToCanvas,
  undoHistory,
  zoomViewportAtPoint,
  type CanvasElement,
  type CanvasPoint,
  type CanvasViewport,
  type MasterCanvasPreferences,
  type MasterCanvasTool,
  type TextElement,
} from '../utils/masterCanvas';
import { Lock, Unlock } from 'lucide-react';
import { AnalogClockFace } from './AnalogClockFace';
import { MiniRequestNodeGraph } from './MiniRequestNodeGraph';
import { MasterNotificationStack } from './MasterNotificationStack';
import { MasterStickyMarkdown } from './MasterStickyMarkdown';
import { BaseTransparentStickyNote, BaseTransparentWidget } from './ui/BaseTransparentWidget';

export interface MasterServiceViewProps {
  refreshTick?: number;
  overlayTopOffsetPx?: number;
  onNavigateTab?: (tab: ActiveTab) => void;
  isRemote?: boolean;
  remoteWorkerId?: string | null;
}


type DraftShape =
  | { kind: 'stroke'; points: CanvasPoint[] }
  | { kind: 'rect'; start: CanvasPoint; current: CanvasPoint }
  | { kind: 'arrow'; start: CanvasPoint; current: CanvasPoint };

type ActiveWidgetDrag = {
  widget: 'notifications' | 'requestGraph' | 'date' | 'weather';
  startX: number;
  startY: number;
  origOffsetX: number;
  origOffsetY: number;
};

type ActiveNoteDrag = {
  id: string;
  mode: 'move' | 'resize';
  startClientX: number;
  startClientY: number;
  origX: number;
  origY: number;
  origW: number;
  origH: number;
};

export function MasterServiceView({
  refreshTick = 0,
  onNavigateTab,
  isRemote = false,
  remoteWorkerId = null,
}: MasterServiceViewProps) {
  const { themeId, mode } = useATAXTheme();
  const skin = useMemo(() => resolveConstellationThemeSkin(themeId, mode), [themeId, mode]);

  const rootRef = useRef<HTMLDivElement | null>(null);
  const [size, setSize] = useState({ width: 1440, height: 900 });

  const [now, setNow] = useState(() => new Date());
  const [prefs, setPrefs] = useState<MasterCanvasPreferences>(() => loadMasterPreferences());

  const [tool, setTool] = useState<MasterCanvasTool>('select');
  const [viewport, setViewport] = useState<CanvasViewport>(() => loadMasterViewport());
  const [spacePressed, setSpacePressed] = useState(false);

  const [history, setHistory] = useState(() => createHistory<CanvasElement[]>(loadMasterElements()));
  const elements = history.present;
  const [selectedElementId, setSelectedElementId] = useState<string | null>(null);
  const [editingTextId, setEditingTextId] = useState<string | null>(null);

  const [stickyNotes, setStickyNotes] = useState<StickyNoteItem[]>(() => {
    const all = loadStickyNotes();
    return all.filter((n) => n.scopeKey === MASTER_SCOPE_KEY);
  });
  const [selectedNoteId, setSelectedNoteId] = useState<string | null>(null);
  const [editingNoteId, setEditingNoteId] = useState<string | null>(null);
  const hydratedStickyOnceRef = useRef(false);

  // Pull sticky notes from server/Supabase ledger on mount and refresh so notes survive reloads & deployments
  useEffect(() => {
    let active = true;
    void pullVisualStateFromServer().then((ok) => {
      if (!active) return;
      const all = loadStickyNotes();
      const scoped = all.filter((n) => n.scopeKey === MASTER_SCOPE_KEY);
      if (scoped.length > 0) {
        setStickyNotes(scoped);
        hydratedStickyOnceRef.current = true;
        return;
      }
      if (!hydratedStickyOnceRef.current) {
        hydratedStickyOnceRef.current = true;
        const starter = createStarterMasterStickyNotes(
          typeof window !== 'undefined' ? window.innerWidth : 1440,
          typeof window !== 'undefined' ? window.innerHeight : 900,
        );
        saveStickyNotes([...all, ...starter], { immediate: ok });
        setStickyNotes(starter);
      }
    });
    return () => {
      active = false;
    };
  }, [refreshTick]);

  const [draftShape, setDraftShape] = useState<DraftShape | null>(null);
  const panStateRef = useRef<{
    startX: number;
    startY: number;
    origVx: number;
    origVy: number;
  } | null>(null);
  const noteDragRef = useRef<ActiveNoteDrag | null>(null);
  const widgetDragRef = useRef<ActiveWidgetDrag | null>(null);

  const [serverActivity, setServerActivity] = useState<{
    activeDeployments: number;
    activeWorkers: number;
    openWorkSockets: number;
  } | null>(null);
  const [ledgerConfigured, setLedgerConfigured] = useState<boolean | null>(null);

  // Measure viewport container
  useEffect(() => {
    const el = rootRef.current;
    if (!el) return;
    const measure = () => {
      const rect = el.getBoundingClientRect();
      setSize({
        width: Math.max(320, Math.round(rect.width || window.innerWidth)),
        height: Math.max(320, Math.round(rect.height || window.innerHeight)),
      });
    };
    measure();
    if (typeof ResizeObserver === 'undefined') {
      window.addEventListener('resize', measure);
      return () => window.removeEventListener('resize', measure);
    }
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // Tick full-screen analog clock every second
  useEffect(() => {
    const timer = window.setInterval(() => setNow(new Date()), 1000);
    return () => window.clearInterval(timer);
  }, []);

  // Persist elements, preferences, and viewport
  useEffect(() => {
    saveMasterElements(elements);
  }, [elements]);

  useEffect(() => {
    saveMasterPreferences(prefs);
  }, [prefs]);

  useEffect(() => {
    saveMasterViewport(viewport);
  }, [viewport]);

  // Graceful polling of real server activity counts for the mini graph header
  useEffect(() => {
    let active = true;
    const loadServerActivity = async () => {
      try {
        const [healthRes, depRes, wrkRes, wsRes] = await Promise.allSettled([
          fetch('/health', { cache: 'no-store' }),
          fetch('/api/atax-deployments/active', { cache: 'no-store' }),
          isRemote ? Promise.resolve(null) : fetch('/api/substrate/workers', { cache: 'no-store' }),
          fetch('/api/substrate/worksockets', { cache: 'no-store' }),
        ]);
        if (!active) return;

        if (healthRes.status === 'fulfilled' && healthRes.value.ok) {
          const h = (await healthRes.value.json().catch(() => ({}))) as {
            databaseTransport?: string;
          };
          if (h.databaseTransport === 'supabase-data-api') {
            setLedgerConfigured(true);
          } else if (h.databaseTransport === 'unconfigured') {
            setLedgerConfigured(false);
          } else {
            setLedgerConfigured(null);
          }
        } else {
          setLedgerConfigured(null);
        }

        let activeDeployments = 0;
        let activeWorkers = 0;
        let openWorkSockets = 0;
        let anyOk = false;

        if (depRes.status === 'fulfilled' && depRes.value.ok) {
          anyOk = true;
          const d = (await depRes.value.json().catch(() => ({}))) as { deployments?: unknown[]; items?: unknown[] };
          activeDeployments = Array.isArray(d.deployments)
            ? d.deployments.length
            : Array.isArray(d.items)
              ? d.items.length
              : 0;
        }
        if (wrkRes.status === 'fulfilled' && wrkRes.value && wrkRes.value.ok) {
          anyOk = true;
          const w = (await wrkRes.value.json().catch(() => ({}))) as { workers?: Array<{ online?: boolean }> };
          if (Array.isArray(w.workers)) {
            activeWorkers = w.workers.filter((item) => item?.online !== false).length;
          }
        }
        if (wsRes.status === 'fulfilled' && wsRes.value.ok) {
          anyOk = true;
          const s = (await wsRes.value.json().catch(() => ({}))) as { worksockets?: unknown[]; sockets?: unknown[] };
          openWorkSockets = Array.isArray(s.worksockets)
            ? s.worksockets.length
            : Array.isArray(s.sockets)
              ? s.sockets.length
              : 0;
        }
        setServerActivity(anyOk ? { activeDeployments, activeWorkers, openWorkSockets } : null);
      } catch {
        if (active) {
          setServerActivity(null);
          setLedgerConfigured(null);
        }
      }
    };
    void loadServerActivity();
    const timer = window.setInterval(() => void loadServerActivity(), 30_000);
    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, [isRemote, refreshTick]);

  // Persist sticky notes under MASTER_SCOPE_KEY alongside other scopes
  const persistScopedStickyNotes = useCallback(
    (nextScoped: StickyNoteItem[], options?: { immediate?: boolean }) => {
      setStickyNotes(nextScoped);
      const others = loadStickyNotes().filter((n) => n.scopeKey !== MASTER_SCOPE_KEY);
      saveStickyNotes([...others, ...nextScoped], options);
    },
    [],
  );

  const commitElements = useCallback((nextElements: CanvasElement[]) => {
    setHistory((prev) => pushHistory(prev, nextElements));
  }, []);

  const handleUndo = useCallback(() => {
    setHistory((prev) => undoHistory(prev));
  }, []);

  const handleRedo = useCallback(() => {
    setHistory((prev) => redoHistory(prev));
  }, []);

  const spawnStickyAtCanvasPoint = useCallback(
    (pt: CanvasPoint) => {
      const color = MONOCHROME_STICKY_TINTS[stickyNotes.length % MONOCHROME_STICKY_TINTS.length].hex;
      const created = createStickyNote(
        MASTER_SCOPE_KEY,
        pt.x - 110,
        pt.y - 70,
        color,
        '',
        stickyNotes,
        'context',
      );
      created.text = '';
      created.width = 228;
      created.height = 140;
      const next = [...stickyNotes, created];
      persistScopedStickyNotes(next, { immediate: true });
      setSelectedNoteId(created.id);
      setEditingNoteId(created.id);
      setSelectedElementId(null);
      setTool('select');
    },
    [persistScopedStickyNotes, stickyNotes],
  );

  const updateNote = useCallback(
    (id: string, patch: Partial<StickyNoteItem>, options?: { immediate?: boolean }) => {
      persistScopedStickyNotes(
        stickyNotes.map((n) => (n.id === id ? { ...n, ...patch } : n)),
        options,
      );
    },
    [persistScopedStickyNotes, stickyNotes],
  );

  const deleteNote = useCallback(
    (id: string) => {
      markStickyNoteDeleted(id);
      persistScopedStickyNotes(
        stickyNotes.filter((n) => n.id !== id),
        { immediate: true },
      );
      if (selectedNoteId === id) setSelectedNoteId(null);
      if (editingNoteId === id) setEditingNoteId(null);
    },
    [editingNoteId, persistScopedStickyNotes, selectedNoteId, stickyNotes],
  );

  // Keyboard shortcuts
  useEffect(() => {
    const isTypingTarget = (target: EventTarget | null) => {
      if (!(target instanceof HTMLElement)) return false;
      const tag = target.tagName.toLowerCase();
      return tag === 'input' || tag === 'textarea' || target.isContentEditable;
    };

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.code === 'Space' && !isTypingTarget(e.target)) {
        setSpacePressed(true);
        return;
      }
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'z' && !isTypingTarget(e.target)) {
        e.preventDefault();
        if (e.shiftKey) handleRedo();
        else handleUndo();
        return;
      }
      if (isTypingTarget(e.target)) {
        if (e.key === 'Escape') {
          (e.target as HTMLElement).blur();
          setEditingTextId(null);
          setEditingNoteId(null);
        }
        return;
      }

      const key = e.key.toLowerCase();
      if (key === 'v') setTool('select');
      else if (key === 'h') setTool('hand');
      else if (key === 'n') setTool('sticky');
      else if (key === 'd') setTool('draw');
      else if (key === 'r') setTool('rect');
      else if (key === 'a') setTool('arrow');
      else if (key === 't') setTool('text');
      else if (key === 'e') setTool('eraser');
      else if (key === 'escape') {
        setSelectedElementId(null);
        setSelectedNoteId(null);
        setEditingTextId(null);
        setEditingNoteId(null);
        setTool('select');
      } else if ((key === 'delete' || key === 'backspace') && (selectedElementId || selectedNoteId)) {
        e.preventDefault();
        if (selectedElementId) {
          commitElements(elements.filter((el) => el.id !== selectedElementId));
          setSelectedElementId(null);
        } else if (selectedNoteId) {
          deleteNote(selectedNoteId);
        }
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
  }, [commitElements, deleteNote, elements, handleRedo, handleUndo, selectedElementId, selectedNoteId]);

  const toLocalScreen = useCallback((clientX: number, clientY: number): CanvasPoint => {
    const rect = rootRef.current?.getBoundingClientRect();
    if (!rect) return { x: clientX, y: clientY };
    return { x: clientX - rect.left, y: clientY - rect.top };
  }, []);

  const handleCanvasPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!isEventOwnedByLayer(e.target, rootRef.current)) return;
    if (e.button !== 0 && e.button !== 1) return;
    const screenPt = toLocalScreen(e.clientX, e.clientY);
    const canvasPt = screenToCanvas(screenPt.x, screenPt.y, viewport);

    if (tool === 'hand' || spacePressed || e.button === 1) {
      e.currentTarget.setPointerCapture?.(e.pointerId);
      panStateRef.current = {
        startX: e.clientX,
        startY: e.clientY,
        origVx: viewport.x,
        origVy: viewport.y,
      };
      return;
    }

    if (tool === 'sticky') {
      spawnStickyAtCanvasPoint(canvasPt);
      return;
    }

    if (tool === 'text') {
      const id = `txt-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
      const nextText: TextElement = {
        id,
        kind: 'text',
        x: Math.round(canvasPt.x),
        y: Math.round(canvasPt.y),
        text: '',
        color: prefs.inkColor,
        fontSize: 18,
        createdAt: Date.now(),
      };
      commitElements([...elements, nextText]);
      setSelectedElementId(id);
      setEditingTextId(id);
      setSelectedNoteId(null);
      setTool('select');
      return;
    }

    if (tool === 'draw') {
      e.currentTarget.setPointerCapture?.(e.pointerId);
      setDraftShape({ kind: 'stroke', points: [canvasPt] });
      setSelectedElementId(null);
      setSelectedNoteId(null);
      return;
    }

    if (tool === 'rect') {
      e.currentTarget.setPointerCapture?.(e.pointerId);
      setDraftShape({ kind: 'rect', start: canvasPt, current: canvasPt });
      setSelectedElementId(null);
      setSelectedNoteId(null);
      return;
    }

    if (tool === 'arrow') {
      e.currentTarget.setPointerCapture?.(e.pointerId);
      setDraftShape({ kind: 'arrow', start: canvasPt, current: canvasPt });
      setSelectedElementId(null);
      setSelectedNoteId(null);
      return;
    }

    if (tool === 'eraser') {
      const hit = [...elements].reverse().find((el) => hitTestCanvasElement(el, canvasPt, 16));
      if (hit) {
        commitElements(elements.filter((el) => el.id !== hit.id));
        if (selectedElementId === hit.id) setSelectedElementId(null);
      }
      return;
    }

    // Select mode: hit test canvas elements
    const hit = [...elements].reverse().find((el) => hitTestCanvasElement(el, canvasPt, 12));
    setSelectedElementId(hit ? hit.id : null);
    setSelectedNoteId(null);
  };

  const handleCanvasPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (
      !noteDragRef.current &&
      !widgetDragRef.current &&
      !panStateRef.current &&
      !draftShape &&
      !isEventOwnedByLayer(e.target, rootRef.current)
    ) {
      return;
    }
    const screenPt = toLocalScreen(e.clientX, e.clientY);

    if (noteDragRef.current) {
      if (prefs.widgetsLocked) {
        noteDragRef.current = null;
        return;
      }
      const drag = noteDragRef.current;
      const dx = (e.clientX - drag.startClientX) / viewport.zoom;
      const dy = (e.clientY - drag.startClientY) / viewport.zoom;
      if (drag.mode === 'move') {
        updateNote(drag.id, {
          x: Math.round(drag.origX + dx),
          y: Math.round(drag.origY + dy),
        });
      } else {
        updateNote(drag.id, {
          width: Math.max(180, Math.round(drag.origW + dx)),
          height: Math.max(128, Math.round(drag.origH + dy)),
        });
      }
      return;
    }

    if (widgetDragRef.current) {
      if (prefs.widgetsLocked) {
        widgetDragRef.current = null;
        return;
      }
      const drag = widgetDragRef.current;
      const dx = e.clientX - drag.startX;
      const dy = e.clientY - drag.startY;
      setPrefs((prev) => {
        const nextPos =
          drag.widget === 'date' || drag.widget === 'weather'
            ? {
                x: Math.round(drag.origOffsetX + dx),
                y: Math.round(drag.origOffsetY + dy),
              }
            : {
                x: Math.max(12, Math.round(drag.origOffsetX + (drag.widget === 'notifications' ? dx : -dx))),
                y: Math.max(0, Math.round(drag.origOffsetY - dy)),
              };
        return {
          ...prev,
          widgetPositions: {
            ...prev.widgetPositions,
            [drag.widget]: nextPos,
          },
        };
      });
      return;
    }

    if (panStateRef.current) {
      const p = panStateRef.current;
      setViewport((prev) => ({
        ...prev,
        x: Math.round(p.origVx + (e.clientX - p.startX)),
        y: Math.round(p.origVy + (e.clientY - p.startY)),
      }));
      return;
    }

    if (!draftShape) return;
    const canvasPt = screenToCanvas(screenPt.x, screenPt.y, viewport);
    if (draftShape.kind === 'stroke') {
      const last = draftShape.points[draftShape.points.length - 1];
      if (!last || Math.hypot(canvasPt.x - last.x, canvasPt.y - last.y) >= 2.2) {
        setDraftShape({ kind: 'stroke', points: [...draftShape.points, canvasPt] });
      }
    } else if (draftShape.kind === 'rect') {
      setDraftShape({ ...draftShape, current: canvasPt });
    } else {
      setDraftShape({ ...draftShape, current: canvasPt });
    }
  };

  const handleCanvasPointerUp = () => {
    const hadNoteDrag = Boolean(noteDragRef.current);
    noteDragRef.current = null;
    widgetDragRef.current = null;
    panStateRef.current = null;
    if (hadNoteDrag) {
      void flushVisualStateSync();
    }

    if (!draftShape) return;
    if (draftShape.kind === 'stroke' && draftShape.points.length >= 1) {
      commitElements([
        ...elements,
        {
          id: `stk-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
          kind: 'stroke',
          points: draftShape.points,
          color: prefs.inkColor,
          width: 2.6,
          createdAt: Date.now(),
        },
      ]);
    } else if (draftShape.kind === 'rect') {
      const bounds = normalizeRectBounds(
        draftShape.start.x,
        draftShape.start.y,
        draftShape.current.x,
        draftShape.current.y,
      );
      if (bounds.width > 8 && bounds.height > 8) {
        commitElements([
          ...elements,
          {
            id: `rct-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
            kind: 'rect',
            ...bounds,
            color: prefs.inkColor,
            strokeWidth: 1.8,
            createdAt: Date.now(),
          },
        ]);
      }
    } else if (draftShape.kind === 'arrow') {
      const dist = Math.hypot(
        draftShape.current.x - draftShape.start.x,
        draftShape.current.y - draftShape.start.y,
      );
      if (dist > 10) {
        commitElements([
          ...elements,
          {
            id: `arr-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
            kind: 'arrow',
            x1: draftShape.start.x,
            y1: draftShape.start.y,
            x2: draftShape.current.x,
            y2: draftShape.current.y,
            color: prefs.inkColor,
            strokeWidth: 2,
            createdAt: Date.now(),
          },
        ]);
      }
    }
    setDraftShape(null);
  };

  const handleWheel = (e: React.WheelEvent<HTMLDivElement>) => {
    if (!isEventOwnedByLayer(e.target, rootRef.current)) {
      return;
    }
    if (
      (e.target as HTMLElement)?.closest(
        'textarea, input, select, [data-allow-scroll="true"], [data-master-note], [data-master-ui], [data-constellation-overlay], [role="dialog"]',
      )
    ) {
      return;
    }
    if (e.ctrlKey || e.metaKey) {
      e.preventDefault();
      const screenPt = toLocalScreen(e.clientX, e.clientY);
      const factor = e.deltaY < 0 ? 1.1 : 0.9;
      setViewport((prev) => zoomViewportAtPoint(prev, prev.zoom * factor, screenPt.x, screenPt.y));
    }
  };

  const handleCanvasDoubleClick = (e: React.MouseEvent<HTMLDivElement>) => {
    if (!isEventOwnedByLayer(e.target, rootRef.current)) {
      return;
    }
    if ((e.target as HTMLElement)?.closest('[data-master-note], [data-master-ui], textarea, input, button')) {
      return;
    }
    const screenPt = toLocalScreen(e.clientX, e.clientY);
    spawnStickyAtCanvasPoint(screenToCanvas(screenPt.x, screenPt.y, viewport));
  };

  const cursorClass =
    spacePressed || tool === 'hand'
      ? 'cursor-grab active:cursor-grabbing'
      : tool === 'draw' || tool === 'rect' || tool === 'arrow' || tool === 'sticky'
        ? 'cursor-crosshair'
        : tool === 'text'
          ? 'cursor-text'
          : tool === 'eraser'
            ? 'cursor-cell'
            : 'cursor-default';

  return (
    <div
      ref={rootRef}
      data-testid="master-service-view"
      {...{ [LAYER_ATTR]: 'true', [LAYER_KIND_ATTR]: 'canvas' }}
      className={`relative h-full w-full overflow-hidden select-none ${cursorClass}`}
      onPointerDown={handleCanvasPointerDown}
      onPointerMove={handleCanvasPointerMove}
      onPointerUp={handleCanvasPointerUp}
      onPointerCancel={handleCanvasPointerUp}
      onWheel={handleWheel}
      onDoubleClick={handleCanvasDoubleClick}
    >
      {/* Persistent starry sky lives at root App.tsx shell; clock face renders directly over it */}
      <AnalogClockFace
        date={now}
        skin={skin}
        width={size.width}
        height={size.height}
        opacity={0.34}
        dateOffset={prefs.widgetPositions.date}
        weatherOffset={prefs.widgetPositions.weather}
        widgetsLocked={prefs.widgetsLocked}
        onStartWidgetDrag={(widget, e) => {
          if (prefs.widgetsLocked) return;
          widgetDragRef.current = {
            widget,
            startX: e.clientX,
            startY: e.clientY,
            origOffsetX: prefs.widgetPositions[widget].x,
            origOffsetY: prefs.widgetPositions[widget].y,
          };
        }}
      />

      {/* Subtle transparent UI Lock / Unlock button for clock face widgets */}
      <div
        data-master-ui="true"
        className="absolute right-5 top-[74px] z-[30]"
        onPointerDown={(e) => e.stopPropagation()}
      >
        <BaseTransparentWidget
          as="button"
          variant="seamless"
          data-testid="master-ui-lock-toggle"
          aria-pressed={prefs.widgetsLocked}
          aria-label={prefs.widgetsLocked ? 'Unlock clock face widgets' : 'Lock clock face widgets'}
          title={
            prefs.widgetsLocked
              ? 'Widgets locked — click to allow moving and resizing'
              : 'Click to lock widgets against moving and resizing'
          }
          onClick={(e) => {
            e.stopPropagation();
            noteDragRef.current = null;
            widgetDragRef.current = null;
            setPrefs((prev) => ({
              ...prev,
              widgetsLocked: !prev.widgetsLocked,
            }));
          }}
          className={`inline-flex h-8 w-8 items-center justify-center rounded-sm transition-opacity cursor-pointer ${
            prefs.widgetsLocked
              ? 'text-white/95 opacity-95'
              : 'text-white/55 opacity-70 hover:text-white hover:opacity-100'
          }`}
        >
          {prefs.widgetsLocked ? (
            <Lock className="h-4 w-4" aria-hidden="true" />
          ) : (
            <Unlock className="h-4 w-4" aria-hidden="true" />
          )}
        </BaseTransparentWidget>
      </div>

      {/* LAYER 2: Infinite pan/zoom canvas (drawings + monochrome translucent sticky notes) */}
      <div
        data-testid="master-canvas-world"
        className="pointer-events-none absolute inset-0 z-[12] origin-top-left"
        style={{
          transform: `translate3d(${viewport.x}px, ${viewport.y}px, 0) scale(${viewport.zoom})`,
        }}
      >
        {/* Vector Drawing Layer */}
        <svg
          data-testid="master-draw-layer"
          className="pointer-events-none absolute left-0 top-0 overflow-visible"
          width="1"
          height="1"
          aria-hidden="true"
        >
          <defs>
            {MASTER_INK_SWATCHES.map((swatch) => {
              const safeId = swatch.hex.replace('#', '');
              return (
                <marker
                  key={safeId}
                  id={`master-arrow-${safeId}`}
                  markerWidth="10"
                  markerHeight="10"
                  refX="8"
                  refY="5"
                  orient="auto"
                >
                  <path d="M 0 1 L 8 5 L 0 9" fill="none" stroke={swatch.hex} strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
                </marker>
              );
            })}
          </defs>

          {elements.map((el) => {
            const isSel = selectedElementId === el.id;
            if (el.kind === 'stroke') {
              return (
                <path
                  key={el.id}
                  d={pointsToSvgPath(el.points)}
                  fill="none"
                  stroke={el.color}
                  strokeWidth={isSel ? el.width + 1.5 : el.width}
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  opacity={isSel ? 1 : 0.92}
                />
              );
            }
            if (el.kind === 'rect') {
              return (
                <rect
                  key={el.id}
                  x={el.x}
                  y={el.y}
                  width={el.width}
                  height={el.height}
                  rx={8}
                  fill="rgba(255,255,255,0.03)"
                  stroke={el.color}
                  strokeWidth={isSel ? el.strokeWidth + 1.2 : el.strokeWidth}
                  strokeDasharray={isSel ? '6 4' : undefined}
                />
              );
            }
            if (el.kind === 'arrow') {
              const markerId = `master-arrow-${el.color.replace('#', '')}`;
              return (
                <line
                  key={el.id}
                  x1={el.x1}
                  y1={el.y1}
                  x2={el.x2}
                  y2={el.y2}
                  stroke={el.color}
                  strokeWidth={isSel ? el.strokeWidth + 1.2 : el.strokeWidth}
                  strokeLinecap="round"
                  markerEnd={`url(#${markerId})`}
                />
              );
            }
            return null;
          })}

          {/* In-progress drawing preview */}
          {draftShape?.kind === 'stroke' && (
            <path
              d={pointsToSvgPath(draftShape.points)}
              fill="none"
              stroke={prefs.inkColor}
              strokeWidth={2.6}
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          )}
          {draftShape?.kind === 'rect' && (() => {
            const b = normalizeRectBounds(
              draftShape.start.x,
              draftShape.start.y,
              draftShape.current.x,
              draftShape.current.y,
            );
            return (
              <rect
                x={b.x}
                y={b.y}
                width={b.width}
                height={b.height}
                rx={8}
                fill="rgba(255,255,255,0.05)"
                stroke={prefs.inkColor}
                strokeWidth={1.8}
                strokeDasharray="4 4"
              />
            );
          })()}
          {draftShape?.kind === 'arrow' && (
            <line
              x1={draftShape.start.x}
              y1={draftShape.start.y}
              x2={draftShape.current.x}
              y2={draftShape.current.y}
              stroke={prefs.inkColor}
              strokeWidth={2}
              strokeLinecap="round"
              strokeDasharray="4 3"
            />
          )}
        </svg>

        {/* Freeform Canvas Text Elements */}
        {elements
          .filter((el): el is TextElement => el.kind === 'text')
          .map((el) => {
            const isEditing = editingTextId === el.id;
            const isSel = selectedElementId === el.id;
            return (
              <div
                key={el.id}
                data-master-note="true"
                onPointerDown={(e) => {
                  if (tool === 'eraser') return;
                  e.stopPropagation();
                  setSelectedElementId(el.id);
                  setSelectedNoteId(null);
                }}
                onDoubleClick={(e) => {
                  e.stopPropagation();
                  setEditingTextId(el.id);
                }}
                className="pointer-events-auto absolute"
                style={{ left: `${el.x}px`, top: `${el.y}px` }}
              >
                {isEditing ? (
                  <input
                    autoFocus
                    type="text"
                    aria-label="Canvas text annotation"
                    value={el.text}
                    onChange={(e) => {
                      const next = elements.map((item) =>
                        item.id === el.id ? { ...item, text: e.target.value } : item,
                      );
                      setHistory((prev) => ({ ...prev, present: next }));
                    }}
                    onBlur={() => {
                      setEditingTextId(null);
                      if (!el.text.trim()) {
                        commitElements(elements.filter((item) => item.id !== el.id));
                      }
                    }}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        e.currentTarget.blur();
                      }
                    }}
                    placeholder="Type note…"
                    className="min-w-[140px] rounded-md border border-white/30 bg-[#050914]/75 px-2 py-1 text-base font-medium text-white backdrop-blur-md focus:outline-none"
                    style={{ color: el.color, fontSize: `${el.fontSize}px` }}
                  />
                ) : (
                  <span
                    className={`block whitespace-pre-wrap px-1.5 py-0.5 font-medium rounded-sm ${
                      isSel ? 'outline outline-1 outline-white/70 bg-white/10' : ''
                    }`}
                    style={{
                      color: el.color,
                      fontSize: `${el.fontSize}px`,
                      textShadow: '0 2px 10px rgba(0,0,0,0.6)',
                    }}
                  >
                    {el.text || 'Note'}
                  </span>
                )}
              </div>
            );
          })}

        {/* Minimal Monochrome Markdown Sticky Notes Layer */}
        {stickyNotes.map((note) => {
          const isSelected = selectedNoteId === note.id;
          const isEditing = editingNoteId === note.id;
          const markdown = getStickyNoteMarkdown(note);

          return (
            <BaseTransparentStickyNote
              key={note.id}
              color={note.color}
              selected={isSelected}
              data-testid={`master-sticky-note-${note.id}`}
              tabIndex={0}
              aria-label="Sticky note"
              onFocus={() => setSelectedNoteId(note.id)}
              onPointerDown={(e) => {
                if (tool === 'eraser') {
                  e.stopPropagation();
                  deleteNote(note.id);
                  return;
                }
                e.stopPropagation();
                setSelectedNoteId(note.id);
                setSelectedElementId(null);
                if (
                  !prefs.widgetsLocked &&
                  !isEditing &&
                  !(e.target as HTMLElement).closest('button, textarea')
                ) {
                  noteDragRef.current = {
                    id: note.id,
                    mode: 'move',
                    startClientX: e.clientX,
                    startClientY: e.clientY,
                    origX: note.x,
                    origY: note.y,
                    origW: note.width || 228,
                    origH: note.height || 140,
                  };
                }
              }}
              onDoubleClick={(e) => {
                e.stopPropagation();
                setSelectedNoteId(note.id);
                setEditingNoteId(note.id);
                if (note.text !== markdown) {
                  updateNote(note.id, { text: markdown, name: '', noteType: 'context', rules: undefined });
                }
              }}
              className={`pointer-events-auto absolute ${
                isEditing
                  ? 'cursor-text'
                  : prefs.widgetsLocked
                    ? 'cursor-default'
                    : 'cursor-grab active:cursor-grabbing'
              }`}
              style={{
                left: `${note.x}px`,
                top: `${note.y}px`,
                width: `${note.width || 228}px`,
                height: `${note.height || 140}px`,
              }}
            >

              {/* Markdown Body (click/double-click to edit raw Markdown, blur/Esc to render) */}
              {isEditing ? (
                <textarea
                  autoFocus
                  data-allow-scroll="true"
                  aria-label="Sticky note markdown editor"
                  value={note.text}
                  onChange={(e) =>
                    updateNote(note.id, { text: e.target.value, name: '', noteType: 'context', rules: undefined })
                  }
                  onBlur={() => {
                    setEditingNoteId((prev) => (prev === note.id ? null : prev));
                    void flushVisualStateSync();
                  }}
                  placeholder={'# Title\nWrite Markdown…'}
                  className="flex-1 w-full resize-none bg-transparent px-3 py-2.5 pr-4 font-sans text-[12px] leading-snug text-white/90 placeholder:text-white/35 focus:outline-none"
                />
              ) : (
                <div
                  data-allow-scroll="true"
                  className="flex-1 overflow-y-auto px-3 py-2.5 pr-4"
                >
                  <MasterStickyMarkdown markdown={markdown} />
                </div>
              )}

              {/* Subtle corner resize handle (hover/selection only, hidden when locked) */}
              {!prefs.widgetsLocked && (
                <button
                  type="button"
                  aria-label="Resize sticky note"
                  title="Drag to resize"
                  onPointerDown={(e) => {
                    e.stopPropagation();
                    if (prefs.widgetsLocked) return;
                    noteDragRef.current = {
                      id: note.id,
                      mode: 'resize',
                      startClientX: e.clientX,
                      startClientY: e.clientY,
                      origX: note.x,
                      origY: note.y,
                      origW: note.width || 228,
                      origH: note.height || 140,
                    };
                  }}
                  className={`absolute bottom-1 right-1 h-4 w-4 cursor-nwse-resize text-white/40 hover:text-white transition-opacity ${
                    isSelected ? 'opacity-65' : 'opacity-0 group-hover:opacity-60'
                  }`}
                >
                  <svg viewBox="0 0 12 12" className="w-3 h-3" fill="none" aria-hidden="true">
                    <path d="M10 4L4 10M10 8L8 10" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
                  </svg>
                </button>
              )}
            </BaseTransparentStickyNote>
          );
        })}
      </div>

      {/* LAYER 3: Seamless Borderless Messages Notifications */}
      {prefs.showNotifications && (
        <div
          data-master-ui="true"
          className="absolute z-[20]"
          style={{
            left: `${prefs.widgetPositions.notifications.x}px`,
            bottom: `${Math.max(24, prefs.widgetPositions.notifications.y + 24)}px`,
          }}
          onPointerDown={(e) => e.stopPropagation()}
        >
          <MasterNotificationStack
            refreshTick={refreshTick}
            onNavigateTab={onNavigateTab}
            isRemote={isRemote}
            remoteWorkerId={remoteWorkerId}
            onDragHandlePointerDown={(e) => {
              e.stopPropagation();
              if (prefs.widgetsLocked) return;
              widgetDragRef.current = {
                widget: 'notifications',
                startX: e.clientX,
                startY: e.clientY,
                origOffsetX: prefs.widgetPositions.notifications.x,
                origOffsetY: prefs.widgetPositions.notifications.y,
              };
            }}
          />
        </div>
      )}

      {/* LAYER 3: Seamless Borderless Miniaturized Monochromatic Request Node Graph */}
      {prefs.showRequestGraph && (
        <div
          data-master-ui="true"
          className="absolute z-[20] hidden md:block"
          style={{
            right: `${prefs.widgetPositions.requestGraph.x}px`,
            bottom: `${Math.max(24, prefs.widgetPositions.requestGraph.y + 24)}px`,
          }}
          onPointerDown={(e) => e.stopPropagation()}
        >
          <MiniRequestNodeGraph
            nodeShape={skin.nodeShape}
            onNavigateTab={onNavigateTab}
            serverActivity={serverActivity}
            ledgerConfigured={ledgerConfigured}
            onDragHandlePointerDown={(e) => {
              e.stopPropagation();
              if (prefs.widgetsLocked) return;
              widgetDragRef.current = {
                widget: 'requestGraph',
                startX: e.clientX,
                startY: e.clientY,
                origOffsetX: prefs.widgetPositions.requestGraph.x,
                origOffsetY: prefs.widgetPositions.requestGraph.y,
              };
            }}
          />
        </div>
      )}
    </div>
  );
}
