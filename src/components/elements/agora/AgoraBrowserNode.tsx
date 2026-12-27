import React, { useState } from 'react';
import {
  Globe,
  GripHorizontal,
  Lock,
  Maximize2,
  MessageSquarePlus,
  Minimize2,
  Trash2,
  Unlock,
} from 'lucide-react';
import type { BoardBrowserElement } from '../../../types/agoraBoard';
import { BrowserWorkspaceView } from '../../BrowserWorkspaceView';

interface AgoraBrowserNodeProps {
  element: BoardBrowserElement;
  selected: boolean;
  refreshTick: number;
  scopedWorkerId?: string | null;
  scopedChannelTitle?: string | null;
  initialBrowserSessionId?: string | null;
  initialBrowserAutoLive?: 'view' | 'interact' | null;
  initialBrowserProviderSessionId?: string | null;
  initialBrowserStartUrl?: string | null;
  onSelect: (e: React.PointerEvent) => void;
  onHeaderPointerDown: (e: React.PointerEvent) => void;
  onResizePointerDown: (e: React.PointerEvent) => void;
  onUpdate: (patch: Partial<BoardBrowserElement>) => void;
  onDelete: () => void;
  onSendToChat: () => void;
  onDragToChatStart?: (e: React.DragEvent) => void;
  onSessionCountChange?: (counts: { total: number; matchingWorker: number }) => void;
}

export function AgoraBrowserNode({
  element,
  selected,
  refreshTick,
  scopedWorkerId = null,
  scopedChannelTitle = null,
  initialBrowserSessionId = null,
  initialBrowserAutoLive = null,
  initialBrowserProviderSessionId = null,
  initialBrowserStartUrl = null,
  onSelect,
  onHeaderPointerDown,
  onResizePointerDown,
  onUpdate,
  onDelete,
  onSendToChat,
  onDragToChatStart,
  onSessionCountChange,
}: AgoraBrowserNodeProps) {
  const [interactive, setInteractive] = useState(true);
  const minimized = Boolean(element.minimized);

  return (
    <div
      data-board-element={element.id}
      data-testid={`agora-browser-node-${element.id}`}
      onPointerDown={onSelect}
      style={{
        left: `${element.x}px`,
        top: `${element.y}px`,
        width: `${Math.max(minimized ? 280 : 380, element.width)}px`,
        height: minimized ? '44px' : `${Math.max(260, element.height)}px`,
        zIndex: 18 + Math.min(10, element.zIndex || 2),
      }}
      className={`pointer-events-auto absolute flex flex-col overflow-hidden rounded-lg bg-[#080d19]/92 backdrop-blur-md transition-shadow ${
        selected
          ? 'border border-sky-400/75 shadow-[0_0_0_2px_rgba(56,189,248,0.22),0_18px_42px_rgba(0,0,0,0.52)]'
          : 'border border-white/[0.14] shadow-[0_14px_34px_rgba(0,0,0,0.44)]'
      }`}
    >
      {/* Movable Title / Drag Header */}
      <div
        onPointerDown={(e) => {
          if ((e.target as HTMLElement).closest('button, input')) return;
          onHeaderPointerDown(e);
        }}
        className="flex h-11 shrink-0 items-center justify-between gap-2 border-b border-white/[0.08] bg-white/[0.03] px-2.5 cursor-grab active:cursor-grabbing select-none"
      >
        <div className="flex items-center gap-2 min-w-0 flex-1">
          <GripHorizontal className="w-3.5 h-3.5 text-white/35 shrink-0" aria-hidden="true" />
          <Globe className="w-3.5 h-3.5 text-sky-300 shrink-0" aria-hidden="true" />
          <input
            type="text"
            aria-label="Browser frame title"
            value={element.title}
            onChange={(e) => onUpdate({ title: e.target.value })}
            className="min-w-0 flex-1 bg-transparent text-xs font-medium text-white/90 focus:outline-none focus:bg-white/[0.06] rounded px-1 py-0.5 truncate"
          />
        </div>

        <div className="flex items-center gap-0.5 shrink-0">
          <button
            type="button"
            draggable
            onDragStart={(e) => {
              onDragToChatStart?.(e);
            }}
            onClick={(e) => {
              e.stopPropagation();
              onSendToChat();
            }}
            title="Click or drag into chat composer to reference this browser"
            aria-label="Reference browser in chat"
            className="inline-flex h-7 w-7 items-center justify-center rounded text-white/55 hover:bg-white/[0.08] hover:text-sky-200 transition-colors cursor-pointer"
          >
            <MessageSquarePlus className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              setInteractive((v) => !v);
            }}
            title={interactive ? 'Lock browser to pan canvas easily' : 'Unlock browser interaction'}
            aria-label={interactive ? 'Lock browser interaction' : 'Unlock browser interaction'}
            className={`inline-flex h-7 w-7 items-center justify-center rounded transition-colors cursor-pointer ${
              interactive
                ? 'text-white/55 hover:bg-white/[0.08] hover:text-white'
                : 'bg-white/[0.10] text-amber-200'
            }`}
          >
            {interactive ? <Unlock className="w-3.5 h-3.5" /> : <Lock className="w-3.5 h-3.5" />}
          </button>
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onUpdate({ minimized: !minimized });
            }}
            title={minimized ? 'Expand browser frame' : 'Minimize browser frame'}
            aria-label={minimized ? 'Expand browser frame' : 'Minimize browser frame'}
            className="inline-flex h-7 w-7 items-center justify-center rounded text-white/55 hover:bg-white/[0.08] hover:text-white transition-colors cursor-pointer"
          >
            {minimized ? <Maximize2 className="w-3.5 h-3.5" /> : <Minimize2 className="w-3.5 h-3.5" />}
          </button>
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onDelete();
            }}
            title="Remove browser frame from board"
            aria-label="Remove browser frame"
            className="inline-flex h-7 w-7 items-center justify-center rounded text-white/45 hover:bg-rose-500/15 hover:text-rose-200 transition-colors cursor-pointer"
          >
            <Trash2 className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      {/* Embedded Live Browser Workspace Body */}
      {!minimized && (
        <div
          className="relative flex-1 min-h-0 overflow-hidden bg-[#060a14]"
          onWheel={(e) => {
            if (interactive) e.stopPropagation();
          }}
          onPointerDown={(e) => {
            if (interactive) e.stopPropagation();
          }}
        >
          <BrowserWorkspaceView
            embedded
            refreshTick={refreshTick}
            scopedWorkerId={scopedWorkerId}
            scopedChannelTitle={scopedChannelTitle}
            initialSessionId={element.sessionId || initialBrowserSessionId}
            initialAutoLive={initialBrowserAutoLive}
            initialProviderSessionId={initialBrowserProviderSessionId}
            initialStartUrl={element.url || initialBrowserStartUrl}
            onSessionCountChange={onSessionCountChange}
          />
          {!interactive && (
            <div className="absolute inset-0 bg-transparent cursor-grab" aria-hidden="true" />
          )}
        </div>
      )}

      {/* Resize Corner Handle */}
      {!minimized && (
        <button
          type="button"
          aria-label="Resize browser frame"
          title="Drag to resize"
          onPointerDown={(e) => {
            e.stopPropagation();
            onResizePointerDown(e);
          }}
          className="absolute bottom-0.5 right-0.5 h-5 w-5 flex items-center justify-center text-white/40 hover:text-white cursor-nwse-resize"
        >
          <svg viewBox="0 0 12 12" className="w-3 h-3" fill="none" aria-hidden="true">
            <path d="M10 3L3 10M10 7L7 10" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
          </svg>
        </button>
      )}
    </div>
  );
}
