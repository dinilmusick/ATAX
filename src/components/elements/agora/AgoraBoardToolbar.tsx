import React, { useState } from 'react';
import {
  ArrowRight,
  ChevronDown,
  Circle,
  Cloud,
  Copy,
  Database,
  Diamond,
  Download,
  Eraser,
  Frame,
  Globe,
  Grid3X3,
  Hand,
  Hexagon,
  Highlighter,
  Layers,
  LayoutTemplate,
  Lock,
  Map as MapIcon,
  Maximize,
  Minus,
  MousePointer2,
  PenTool,
  Plus,
  Redo2,
  Square,
  Star,
  StickyNote,
  Trash2,
  Triangle,
  Type,
  Undo2,
  Unlock,
  Upload,
} from 'lucide-react';
import { BaseTransparentWidget } from '../../ui/BaseTransparentWidget';
import type {
  AgoraBoardRecord,
  BoardArrowRouting,
  BoardBlueprintId,
  BoardElementStyle,
  BoardFillStyle,
  BoardShapeKind,
  BoardStrokeStyle,
  BoardTool,
} from '../../../types/agoraBoard';
import { BOARD_FILL_SWATCHES, BOARD_STROKE_SWATCHES } from '../../../utils/agoraBoard';
import { SHAPE_CATALOG } from './BoardShapeRenderer';

const SHAPE_ICONS: Record<BoardShapeKind, React.ComponentType<{ className?: string }>> = {
  rect: Square,
  'round-rect': Square,
  ellipse: Circle,
  diamond: Diamond,
  triangle: Triangle,
  cylinder: Database,
  hexagon: Hexagon,
  parallelogram: Minus,
  cloud: Cloud,
  star: Star,
};

interface TopBoardBarProps {
  boards: AgoraBoardRecord[];
  activeBoard: AgoraBoardRecord;
  canUndo: boolean;
  canRedo: boolean;
  onSelectBoard: (boardId: string) => void;
  onCreateBoard: () => void;
  onRenameBoard: (boardId: string, name: string) => void;
  onDuplicateBoard: (boardId: string) => void;
  onDeleteBoard: (boardId: string) => void;
  onInsertBlueprint: (blueprint: BoardBlueprintId) => void;
  onUndo: () => void;
  onRedo: () => void;
  onExportSvg: () => void;
  onExportJson: () => void;
  onImportJson: () => void;
  onToggleLayers: () => void;
  layersOpen: boolean;
}

export function AgoraBoardTopBar({
  boards,
  activeBoard,
  canUndo,
  canRedo,
  onSelectBoard,
  onCreateBoard,
  onRenameBoard,
  onDuplicateBoard,
  onDeleteBoard,
  onInsertBlueprint,
  onUndo,
  onRedo,
  onExportSvg,
  onExportJson,
  onImportJson,
  onToggleLayers,
  layersOpen,
}: TopBoardBarProps) {
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState('');
  const [blueprintsOpen, setBlueprintsOpen] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);

  const commitRename = () => {
    if (renamingId && renameDraft.trim()) {
      onRenameBoard(renamingId, renameDraft.trim());
    }
    setRenamingId(null);
  };

  return (
    <div
      data-board-chrome="true"
      className="pointer-events-auto flex flex-wrap items-center justify-between gap-2 px-3 py-2"
    >
      {/* Board Tabs */}
      <div className="flex items-center gap-1 rounded-lg border border-white/[0.10] bg-[#080d19]/80 p-1 backdrop-blur-md max-w-full overflow-x-auto">
        {boards.map((brd) => {
          const isActive = brd.id === activeBoard.id;
          if (renamingId === brd.id) {
            return (
              <input
                key={brd.id}
                autoFocus
                aria-label="Rename board"
                value={renameDraft}
                onChange={(e) => setRenameDraft(e.target.value)}
                onBlur={commitRename}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') commitRename();
                  if (e.key === 'Escape') setRenamingId(null);
                }}
                className="w-32 rounded bg-white/[0.10] px-2 py-1 text-xs text-white focus:outline-none"
              />
            );
          }
          return (
            <button
              key={brd.id}
              type="button"
              onClick={() => onSelectBoard(brd.id)}
              onDoubleClick={() => {
                setRenamingId(brd.id);
                setRenameDraft(brd.name);
              }}
              title="Click to switch · Double-click to rename"
              className={`shrink-0 whitespace-nowrap rounded-md px-2.5 py-1 text-xs font-medium transition-colors cursor-pointer ${
                isActive
                  ? 'bg-white/[0.13] text-white'
                  : 'text-white/55 hover:bg-white/[0.06] hover:text-white/90'
              }`}
            >
              {brd.name}
            </button>
          );
        })}
        <button
          type="button"
          onClick={onCreateBoard}
          title="Create new board"
          aria-label="New board"
          data-testid="agora-board-new-btn"
          className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-white/60 hover:bg-white/[0.08] hover:text-white transition-colors cursor-pointer"
        >
          <Plus className="w-3.5 h-3.5" />
        </button>
      </div>

      {/* Board Actions */}
      <div className="flex items-center gap-1 rounded-lg border border-white/[0.10] bg-[#080d19]/80 p-1 backdrop-blur-md">
        <button
          type="button"
          disabled={!canUndo}
          onClick={onUndo}
          title="Undo (Ctrl+Z)"
          aria-label="Undo"
          className="inline-flex h-7 w-7 items-center justify-center rounded-md text-white/65 hover:bg-white/[0.08] hover:text-white disabled:opacity-30 cursor-pointer transition-colors"
        >
          <Undo2 className="w-3.5 h-3.5" />
        </button>
        <button
          type="button"
          disabled={!canRedo}
          onClick={onRedo}
          title="Redo (Ctrl+Shift+Z)"
          aria-label="Redo"
          className="inline-flex h-7 w-7 items-center justify-center rounded-md text-white/65 hover:bg-white/[0.08] hover:text-white disabled:opacity-30 cursor-pointer transition-colors"
        >
          <Redo2 className="w-3.5 h-3.5" />
        </button>

        <div className="mx-0.5 h-4 w-px bg-white/[0.10]" aria-hidden="true" />

        {/* Templates / Blueprints Dropdown */}
        <div className="relative">
          <button
            type="button"
            onClick={() => {
              setBlueprintsOpen((v) => !v);
              setMenuOpen(false);
            }}
            data-testid="agora-board-templates-btn"
            className="inline-flex h-7 items-center gap-1.5 whitespace-nowrap rounded-md px-2 text-xs text-white/75 hover:bg-white/[0.08] hover:text-white cursor-pointer transition-colors"
          >
            <LayoutTemplate className="w-3.5 h-3.5" />
            <span className="hidden sm:inline">Templates</span>
            <ChevronDown className="w-3 h-3 opacity-60" />
          </button>
          {blueprintsOpen && (
            <div className="absolute right-0 top-full mt-1.5 w-52 rounded-lg border border-white/[0.12] bg-[#090f1d]/95 p-1 backdrop-blur-md shadow-2xl z-40">
              {(
                [
                  ['architecture', 'System Architecture Map'],
                  ['agent-flow', 'Agent Planning Flow'],
                  ['mind-map', 'Concept Mind Map'],
                  ['sprint-board', 'Sprint Kanban Frames'],
                ] as Array<[BoardBlueprintId, string]>
              ).map(([id, label]) => (
                <button
                  key={id}
                  type="button"
                  onClick={() => {
                    onInsertBlueprint(id);
                    setBlueprintsOpen(false);
                  }}
                  className="w-full rounded-md px-2.5 py-2 text-left text-xs text-white/80 hover:bg-white/[0.08] hover:text-white cursor-pointer"
                >
                  {label}
                </button>
              ))}
            </div>
          )}
        </div>

        <button
          type="button"
          onClick={onToggleLayers}
          aria-pressed={layersOpen}
          title="Toggle board elements list (drag elements into chat)"
          aria-label="Toggle elements panel"
          className={`inline-flex h-7 items-center gap-1.5 whitespace-nowrap rounded-md px-2 text-xs transition-colors cursor-pointer ${
            layersOpen
              ? 'bg-white/[0.14] text-white'
              : 'text-white/75 hover:bg-white/[0.08] hover:text-white'
          }`}
        >
          <Layers className="w-3.5 h-3.5" />
          <span className="hidden sm:inline">Elements</span>
          <span className="text-[10px] tabular-nums text-white/50">{activeBoard.elements.length}</span>
        </button>

        {/* Board Menu */}
        <div className="relative">
          <button
            type="button"
            onClick={() => {
              setMenuOpen((v) => !v);
              setBlueprintsOpen(false);
            }}
            aria-label="Board options"
            className="inline-flex h-7 items-center gap-1 rounded-md px-2 text-xs text-white/70 hover:bg-white/[0.08] hover:text-white cursor-pointer transition-colors"
          >
            <Download className="w-3.5 h-3.5" />
          </button>
          {menuOpen && (
            <div className="absolute right-0 top-full mt-1.5 w-48 rounded-lg border border-white/[0.12] bg-[#090f1d]/95 p-1 backdrop-blur-md shadow-2xl z-40">
              <button
                type="button"
                onClick={() => {
                  onDuplicateBoard(activeBoard.id);
                  setMenuOpen(false);
                }}
                className="flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-xs text-white/80 hover:bg-white/[0.08] cursor-pointer"
              >
                <Copy className="w-3.5 h-3.5" /> Duplicate board
              </button>
              <button
                type="button"
                onClick={() => {
                  onExportSvg();
                  setMenuOpen(false);
                }}
                className="flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-xs text-white/80 hover:bg-white/[0.08] cursor-pointer"
              >
                <Download className="w-3.5 h-3.5" /> Export SVG
              </button>
              <button
                type="button"
                onClick={() => {
                  onExportJson();
                  setMenuOpen(false);
                }}
                className="flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-xs text-white/80 hover:bg-white/[0.08] cursor-pointer"
              >
                <Download className="w-3.5 h-3.5" /> Export JSON
              </button>
              <button
                type="button"
                onClick={() => {
                  onImportJson();
                  setMenuOpen(false);
                }}
                className="flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-xs text-white/80 hover:bg-white/[0.08] cursor-pointer"
              >
                <Upload className="w-3.5 h-3.5" /> Import JSON
              </button>
              {boards.length > 1 && (
                <>
                  <div className="my-1 h-px bg-white/[0.08]" />
                  <button
                    type="button"
                    onClick={() => {
                      onDeleteBoard(activeBoard.id);
                      setMenuOpen(false);
                    }}
                    className="flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-xs text-rose-300 hover:bg-rose-500/15 cursor-pointer"
                  >
                    <Trash2 className="w-3.5 h-3.5" /> Delete board
                  </button>
                </>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

interface DockProps {
  activeTool: BoardTool;
  activeShape: BoardShapeKind;
  onSelectTool: (tool: BoardTool) => void;
  onSelectShape: (shape: BoardShapeKind) => void;
}

export function AgoraBoardToolDock({ activeTool, activeShape, onSelectTool, onSelectShape }: DockProps) {
  const [shapesOpen, setShapesOpen] = useState(false);
  const ActiveShapeIcon = SHAPE_ICONS[activeShape] || Square;

  const toolButtons: Array<{
    id: BoardTool;
    label: string;
    shortcut: string;
    icon: React.ComponentType<{ className?: string }>;
  }> = [
    { id: 'select', label: 'Select', shortcut: 'V', icon: MousePointer2 },
    { id: 'hand', label: 'Pan', shortcut: 'H', icon: Hand },
    { id: 'draw', label: 'Pen', shortcut: 'D', icon: PenTool },
    { id: 'highlighter', label: 'Highlighter', shortcut: 'M', icon: Highlighter },
    { id: 'eraser', label: 'Eraser', shortcut: 'E', icon: Eraser },
    { id: 'arrow', label: 'Arrow', shortcut: 'A', icon: ArrowRight },
    { id: 'line', label: 'Line', shortcut: 'L', icon: Minus },
    { id: 'text', label: 'Text', shortcut: 'T', icon: Type },
    { id: 'sticky', label: 'Sticky note', shortcut: 'N', icon: StickyNote },
    { id: 'frame', label: 'Frame', shortcut: 'F', icon: Frame },
    { id: 'browser', label: 'Browser frame', shortcut: 'B', icon: Globe },
  ];

  return (
    <div
      data-board-chrome="true"
      data-testid="agora-board-toolbar"
      className="pointer-events-auto flex flex-row sm:flex-col items-center gap-0.5 rounded-xl border border-white/[0.12] bg-[#080d19]/78 p-1.5 backdrop-blur-xl shadow-[0_14px_38px_rgba(0,0,0,0.48)] max-w-[calc(100vw-2rem)] sm:max-h-[calc(100vh-12rem)] overflow-x-auto sm:overflow-y-visible sm:overflow-x-visible"
    >
      {toolButtons.slice(0, 5).map(({ id, label, shortcut, icon: Icon }) => {
        const active = activeTool === id;
        return (
          <button
            key={id}
            type="button"
            onClick={() => {
              onSelectTool(id);
              setShapesOpen(false);
            }}
            title={`${label} (${shortcut})`}
            aria-label={`${label} tool`}
            aria-pressed={active}
            className={`inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg transition-colors cursor-pointer ${
              active
                ? 'bg-sky-400/20 text-sky-100 ring-1 ring-sky-400/45'
                : 'text-white/65 hover:bg-white/[0.08] hover:text-white'
            }`}
          >
            <Icon className="w-4 h-4" />
          </button>
        );
      })}

      {/* Shapes Flyout Trigger */}
      <div className="relative">
        <button
          type="button"
          onClick={() => {
            if (activeTool !== 'shape') {
              onSelectTool('shape');
              setShapesOpen(true);
            } else {
              setShapesOpen((v) => !v);
            }
          }}
          title="Shapes (S)"
          aria-label="Shapes tool"
          aria-pressed={activeTool === 'shape'}
          data-testid="agora-board-shapes-btn"
          className={`inline-flex h-8 w-8 sm:w-8 items-center justify-center shrink-0 rounded-lg transition-colors cursor-pointer relative ${
            activeTool === 'shape'
              ? 'bg-sky-400/20 text-sky-100 ring-1 ring-sky-400/45'
              : 'text-white/65 hover:bg-white/[0.08] hover:text-white'
          }`}
        >
          <ActiveShapeIcon className="w-4 h-4" />
        </button>

        {shapesOpen && (
          <div className="absolute bottom-full left-1/2 -translate-x-1/2 mb-2.5 sm:bottom-auto sm:left-full sm:top-0 sm:translate-x-0 sm:mb-0 sm:ml-2.5 grid w-64 grid-cols-2 gap-1 rounded-xl border border-white/[0.12] bg-[#090f1d]/95 p-2 backdrop-blur-xl shadow-2xl z-50">
            {SHAPE_CATALOG.map(({ kind, label }) => {
              const Icon = SHAPE_ICONS[kind];
              const isSelected = activeShape === kind;
              return (
                <button
                  key={kind}
                  type="button"
                  onClick={() => {
                    onSelectShape(kind);
                    onSelectTool('shape');
                    setShapesOpen(false);
                  }}
                  className={`flex items-center gap-2 rounded-lg px-2.5 py-2 text-xs transition-colors cursor-pointer ${
                    isSelected
                      ? 'bg-sky-400/20 text-sky-100'
                      : 'text-white/75 hover:bg-white/[0.08] hover:text-white'
                  }`}
                >
                  <Icon className="w-3.5 h-3.5 shrink-0" />
                  <span className="truncate">{label}</span>
                </button>
              );
            })}
          </div>
        )}
      </div>

      <div className="mx-0.5 sm:mx-0 sm:my-0.5 h-5 w-px sm:h-px sm:w-5 bg-white/[0.10] shrink-0" aria-hidden="true" />

      {toolButtons.slice(5).map(({ id, label, shortcut, icon: Icon }) => {
        const active = activeTool === id;
        return (
          <button
            key={id}
            type="button"
            onClick={() => {
              onSelectTool(id);
              setShapesOpen(false);
            }}
            title={`${label} (${shortcut})`}
            aria-label={`${label} tool`}
            aria-pressed={active}
            data-testid={id === 'browser' ? 'agora-board-browser-tool' : undefined}
            className={`inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg transition-colors cursor-pointer ${
              active
                ? 'bg-sky-400/20 text-sky-100 ring-1 ring-sky-400/45'
                : id === 'browser'
                  ? 'text-sky-300/90 hover:bg-sky-400/15 hover:text-sky-100'
                  : 'text-white/65 hover:bg-white/[0.08] hover:text-white'
            }`}
          >
            <Icon className="w-4 h-4" />
          </button>
        );
      })}
    </div>
  );
}

interface StyleInspectorProps {
  style: BoardElementStyle;
  routing?: BoardArrowRouting;
  locked?: boolean;
  selectionCount: number;
  onChangeStyle: (patch: Partial<BoardElementStyle>) => void;
  onChangeRouting?: (routing: BoardArrowRouting) => void;
  onDuplicate?: () => void;
  onDelete?: () => void;
  onToggleLock?: () => void;
  onSendToChat?: () => void;
}

export function AgoraBoardStyleInspector({
  style,
  routing,
  locked,
  selectionCount,
  onChangeStyle,
  onChangeRouting,
  onDuplicate,
  onDelete,
  onToggleLock,
  onSendToChat,
}: StyleInspectorProps) {
  return (
    <BaseTransparentWidget
      variant="overlay"
      data-board-chrome="true"
      data-board-inspector="true"
      data-testid="agora-element-details-inspector"
      className="pointer-events-auto flex w-56 flex-col gap-3 p-3 text-xs text-white/85"
    >
      {/* Stroke Color */}
      <div>
        <div className="mb-1.5 text-[10px] font-medium uppercase tracking-wider text-white/45">Stroke</div>
        <div className="grid grid-cols-8 gap-1">
          {BOARD_STROKE_SWATCHES.map((s) => (
            <button
              key={s.hex}
              type="button"
              title={s.label}
              aria-label={`Stroke ${s.label}`}
              onClick={() => onChangeStyle({ stroke: s.hex })}
              className={`h-5 w-5 rounded-full border cursor-pointer transition-transform ${
                style.stroke.toLowerCase() === s.hex.toLowerCase()
                  ? 'scale-110 border-white'
                  : 'border-white/20 hover:scale-105'
              }`}
              style={{ backgroundColor: s.hex }}
            />
          ))}
        </div>
      </div>

      {/* Fill Color */}
      <div>
        <div className="mb-1.5 text-[10px] font-medium uppercase tracking-wider text-white/45">Fill</div>
        <div className="grid grid-cols-8 gap-1">
          {BOARD_FILL_SWATCHES.map((s) => (
            <button
              key={s.label}
              type="button"
              title={s.label}
              aria-label={`Fill ${s.label}`}
              onClick={() =>
                onChangeStyle({
                  fill: s.hex,
                  fillStyle: s.hex === 'transparent' ? 'none' : style.fillStyle === 'hachure' ? 'hachure' : 'translucent',
                })
              }
              className={`h-5 w-5 rounded-full border cursor-pointer transition-transform ${
                style.fill === s.hex ? 'scale-110 border-white' : 'border-white/20 hover:scale-105'
              }`}
              style={{
                backgroundColor: s.hex === 'transparent' ? '#0f172a' : s.hex,
              }}
            />
          ))}
        </div>
        <div className="mt-1.5 flex items-center gap-1">
          {(['none', 'translucent', 'solid', 'hachure'] as BoardFillStyle[]).map((fs) => (
            <button
              key={fs}
              type="button"
              onClick={() => onChangeStyle({ fillStyle: fs })}
              className={`flex-1 rounded px-1 py-1 text-[10px] capitalize cursor-pointer transition-colors ${
                style.fillStyle === fs
                  ? 'bg-white/[0.14] text-white'
                  : 'bg-white/[0.04] text-white/55 hover:text-white'
              }`}
            >
              {fs === 'translucent' ? 'Glass' : fs}
            </button>
          ))}
        </div>
      </div>

      {/* Stroke Style & Width */}
      <div className="flex items-center justify-between gap-2">
        <div className="flex flex-1 items-center gap-1">
          {(['solid', 'dashed', 'dotted'] as BoardStrokeStyle[]).map((ss) => (
            <button
              key={ss}
              type="button"
              onClick={() => onChangeStyle({ strokeStyle: ss })}
              className={`flex-1 rounded py-1 text-[10px] capitalize cursor-pointer transition-colors ${
                style.strokeStyle === ss
                  ? 'bg-white/[0.14] text-white'
                  : 'bg-white/[0.04] text-white/55 hover:text-white'
              }`}
            >
              {ss}
            </button>
          ))}
        </div>
      </div>

      <div className="flex items-center justify-between gap-2">
        <span className="text-[10px] text-white/45">Width</span>
        <div className="flex items-center gap-1">
          {[1.5, 2.5, 4, 6].map((w) => (
            <button
              key={w}
              type="button"
              onClick={() => onChangeStyle({ strokeWidth: w })}
              className={`rounded px-1.5 py-0.5 text-[10px] tabular-nums cursor-pointer ${
                Math.abs(style.strokeWidth - w) < 0.6
                  ? 'bg-white/[0.14] text-white'
                  : 'bg-white/[0.04] text-white/55 hover:text-white'
              }`}
            >
              {w}
            </button>
          ))}
        </div>
      </div>

      {/* Arrow Routing */}
      {onChangeRouting && routing && (
        <div>
          <div className="mb-1 text-[10px] font-medium uppercase tracking-wider text-white/45">Connector</div>
          <div className="flex items-center gap-1">
            {(['curved', 'straight', 'elbow'] as BoardArrowRouting[]).map((r) => (
              <button
                key={r}
                type="button"
                onClick={() => onChangeRouting(r)}
                className={`flex-1 rounded py-1 text-[10px] capitalize cursor-pointer ${
                  routing === r ? 'bg-white/[0.14] text-white' : 'bg-white/[0.04] text-white/55 hover:text-white'
                }`}
              >
                {r}
              </button>
            ))}
          </div>
        </div>
      )}

      {/* Selection Actions */}
      {selectionCount > 0 && (
        <div className="border-t border-white/[0.08] pt-2 space-y-1.5">
          {onSendToChat && (
            <button
              type="button"
              onClick={onSendToChat}
              className="w-full rounded-md bg-sky-400/15 hover:bg-sky-400/25 border border-sky-400/35 px-2.5 py-1.5 text-[11px] font-medium text-sky-100 transition-colors cursor-pointer"
            >
              Reference {selectionCount > 1 ? `${selectionCount} elements` : 'in chat'}
            </button>
          )}
          <div className="flex items-center justify-between gap-1">
            <button
              type="button"
              onClick={onDuplicate}
              title="Duplicate (Ctrl+D)"
              aria-label="Duplicate selected"
              className="inline-flex h-7 flex-1 items-center justify-center rounded bg-white/[0.05] text-white/70 hover:bg-white/[0.10] hover:text-white cursor-pointer"
            >
              <Copy className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              onClick={onToggleLock}
              title={locked ? 'Unlock' : 'Lock'}
              aria-label={locked ? 'Unlock selected' : 'Lock selected'}
              className="inline-flex h-7 flex-1 items-center justify-center rounded bg-white/[0.05] text-white/70 hover:bg-white/[0.10] hover:text-white cursor-pointer"
            >
              {locked ? <Unlock className="w-3.5 h-3.5" /> : <Lock className="w-3.5 h-3.5" />}
            </button>
            <button
              type="button"
              onClick={onDelete}
              title="Delete (Del)"
              aria-label="Delete selected"
              className="inline-flex h-7 flex-1 items-center justify-center rounded bg-rose-500/10 text-rose-300 hover:bg-rose-500/20 cursor-pointer"
            >
              <Trash2 className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>
      )}
    </BaseTransparentWidget>
  );
}

export function AgoraBoardZoomControls({
  zoom,
  gridVisible,
  minimapOpen,
  onZoomIn,
  onZoomOut,
  onZoomReset,
  onFitAll,
  onToggleGrid,
  onToggleMinimap,
}: {
  zoom: number;
  gridVisible: boolean;
  minimapOpen: boolean;
  onZoomIn: () => void;
  onZoomOut: () => void;
  onZoomReset: () => void;
  onFitAll: () => void;
  onToggleGrid: () => void;
  onToggleMinimap: () => void;
}) {
  return (
    <div
      data-board-chrome="true"
      className="pointer-events-auto flex items-center gap-0.5 rounded-lg border border-white/[0.10] bg-[#080d19]/82 p-1 text-white/75 backdrop-blur-md"
    >
      <button
        type="button"
        onClick={onZoomOut}
        aria-label="Zoom out"
        className="inline-flex h-7 w-7 items-center justify-center rounded hover:bg-white/[0.08] hover:text-white cursor-pointer"
      >
        <Minus className="w-3.5 h-3.5" />
      </button>
      <button
        type="button"
        onClick={onZoomReset}
        title="Reset zoom to 100%"
        className="min-w-[46px] rounded px-1.5 py-1 text-[11px] font-mono tabular-nums text-white/80 hover:bg-white/[0.08] cursor-pointer"
      >
        {Math.round(zoom * 100)}%
      </button>
      <button
        type="button"
        onClick={onZoomIn}
        aria-label="Zoom in"
        className="inline-flex h-7 w-7 items-center justify-center rounded hover:bg-white/[0.08] hover:text-white cursor-pointer"
      >
        <Plus className="w-3.5 h-3.5" />
      </button>
      <div className="mx-0.5 h-4 w-px bg-white/[0.10]" aria-hidden="true" />
      <button
        type="button"
        onClick={onFitAll}
        title="Fit all elements"
        aria-label="Fit board"
        className="inline-flex h-7 w-7 items-center justify-center rounded hover:bg-white/[0.08] hover:text-white cursor-pointer"
      >
        <Maximize className="w-3.5 h-3.5" />
      </button>
      <button
        type="button"
        onClick={onToggleGrid}
        aria-pressed={gridVisible}
        title="Toggle dot grid"
        aria-label="Toggle grid"
        className={`inline-flex h-7 w-7 items-center justify-center rounded cursor-pointer ${
          gridVisible ? 'bg-white/[0.12] text-white' : 'hover:bg-white/[0.08] hover:text-white'
        }`}
      >
        <Grid3X3 className="w-3.5 h-3.5" />
      </button>
      <button
        type="button"
        onClick={onToggleMinimap}
        aria-pressed={minimapOpen}
        title="Toggle minimap"
        aria-label="Toggle minimap"
        className={`inline-flex h-7 w-7 items-center justify-center rounded cursor-pointer ${
          minimapOpen ? 'bg-white/[0.12] text-white' : 'hover:bg-white/[0.08] hover:text-white'
        }`}
      >
        <MapIcon className="w-3.5 h-3.5" />
      </button>
    </div>
  );
}
