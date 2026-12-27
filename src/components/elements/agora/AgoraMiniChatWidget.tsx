import React, { useEffect, useRef, useState } from 'react';
import {
  AtSign,
  Bot,
  Box,
  ChevronDown,
  ChevronUp,
  CornerUpLeft,
  Globe,
  GripHorizontal,
  Hash,
  Layers,
  Loader2,
  Maximize2,
  MessageSquare,
  Minimize2,
  Send,
  Sparkles,
  X,
} from 'lucide-react';
import type {
  BoardElementReference,
  BoardOpsPayload,
  MiniChatWidgetState,
} from '../../../types/agoraBoard';
import { BOARD_ELEMENT_DND_MIME } from '../../../types/agoraBoard';
import {
  AiModelBadge,
  RichChatMessage,
  type MentionedEntityRef,
} from '../../RichChatMessage';

export interface MiniChatMessageItem {
  id: string;
  senderType: string;
  senderLabel?: string;
  body: string;
  contentFormat?: string;
  createdAt?: string;
  metadata?: {
    contentFormat?: string;
    polls?: any[];
    questionnaires?: any[];
    mentionedEntities?: MentionedEntityRef[];
    boardRefs?: BoardElementReference[];
    aiModel?: {
      handle?: string;
      modelId?: string;
      providerId?: string;
      displayName?: string;
    };
    contextWindow?: {
      priorCount?: number;
      forwardCount?: number;
    };
  };
}

interface AgoraMiniChatWidgetProps {
  channelTitle: string;
  isGroup: boolean;
  messages: MiniChatMessageItem[];
  loading: boolean;
  sending: boolean;
  thinkingModelLabel: string | null;
  chatError: string | null;
  onDismissError: () => void;
  draft: string;
  onDraftChange: (val: string, caret: number) => void;
  onKeyDown: (e: React.KeyboardEvent<HTMLTextAreaElement>) => void;
  onSend: (e?: React.FormEvent) => void;
  widgetState: MiniChatWidgetState;
  onUpdateWidgetState: (patch: Partial<MiniChatWidgetState>) => void;
  onExpandToFullChat: () => void;
  attachedBoardRefs: BoardElementReference[];
  onRemoveBoardRef: (refId: string) => void;
  onDropBoardRefs: (refs: BoardElementReference[]) => void;
  onFocusBoardElement: (elementId: string, boardId?: string) => void;
  onResolveDroppedIds: (elementIds: string[]) => BoardElementReference[];
  isPointerDragOverComposer: boolean;
  selectedModelLabel?: string | null;
  onClearModel?: () => void;
  onOpenModelPicker?: () => void;
  onOpenEntityPicker?: () => void;
  selectedEntitiesCount?: number;
  replyAnchor?: { id: string; senderLabel?: string; senderType: string; body: string } | null;
  onClearReplyAnchor?: () => void;
  onAnchorMessage?: (msg: MiniChatMessageItem) => void;
  votingPollKey?: string | null;
  submittingQuestionnaireKey?: string | null;
  onVotePoll?: (messageId: string, pollId: string, optionId: string) => void;
  onSubmitQuestionnaire?: (
    messageId: string,
    questionnaireId: string,
    answers: Record<string, string | string[] | number | boolean>
  ) => void;
  onSelectEntityMention?: (entity: MentionedEntityRef) => void;
  onApplyBoardOps: (payload: BoardOpsPayload, messageId: string) => void;
  appliedOpsMessageIds: Set<string>;
  mentionOverlay?: React.ReactNode;
  textareaRef?: React.RefObject<HTMLTextAreaElement | null>;
}

const SIZE_CLASSES: Record<MiniChatWidgetState['size'], string> = {
  minimized: 'w-[256px]',
  compact: 'w-[328px] h-[340px]',
  medium: 'w-[392px] h-[460px]',
  large: 'w-[480px] h-[580px]',
};

function formatTime(iso?: string): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

/**
 * Movable frosted mini chat widget for Agora Collaborate mode, styled to match
 * the MiniRequestNodeGraph and MasterNotificationStack widgets on the main ATAX clock face.
 */
export function AgoraMiniChatWidget({
  channelTitle,
  isGroup,
  messages,
  loading,
  sending,
  thinkingModelLabel,
  chatError,
  onDismissError,
  draft,
  onDraftChange,
  onKeyDown,
  onSend,
  widgetState,
  onUpdateWidgetState,
  onExpandToFullChat,
  attachedBoardRefs,
  onRemoveBoardRef,
  onDropBoardRefs,
  onFocusBoardElement,
  onResolveDroppedIds,
  isPointerDragOverComposer,
  selectedModelLabel,
  onClearModel,
  onOpenModelPicker,
  onOpenEntityPicker,
  selectedEntitiesCount = 0,
  replyAnchor,
  onClearReplyAnchor,
  onAnchorMessage,
  votingPollKey,
  submittingQuestionnaireKey,
  onVotePoll,
  onSubmitQuestionnaire,
  onSelectEntityMention,
  onApplyBoardOps,
  appliedOpsMessageIds,
  mentionOverlay,
  textareaRef,
}: AgoraMiniChatWidgetProps) {
  const [dragOverComposer, setDragOverComposer] = useState(false);
  const messagesEndRef = useRef<HTMLDivElement | null>(null);
  const dragRef = useRef<{
    startX: number;
    startY: number;
    origX: number;
    origY: number;
  } | null>(null);

  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages.length, widgetState.size, thinkingModelLabel]);

  useEffect(() => {
    const onMove = (e: PointerEvent) => {
      const d = dragRef.current;
      if (!d) return;
      const dx = d.startX - e.clientX;
      const dy = d.startY - e.clientY;
      const nextX = Math.max(12, Math.min(window.innerWidth - 180, d.origX + dx));
      const nextY = Math.max(12, Math.min(window.innerHeight - 100, d.origY + dy));
      onUpdateWidgetState({ x: nextX, y: nextY });
    };
    const onUp = () => {
      dragRef.current = null;
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    return () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
    };
  }, [onUpdateWidgetState]);

  const handleHeaderDragStart = (e: React.PointerEvent<HTMLDivElement>) => {
    if ((e.target as HTMLElement).closest('button')) return;
    e.stopPropagation();
    dragRef.current = {
      startX: e.clientX,
      startY: e.clientY,
      origX: widgetState.x,
      origY: widgetState.y,
    };
  };

  const handleCycleSize = () => {
    const nextSize: MiniChatWidgetState['size'] =
      widgetState.size === 'compact'
        ? 'medium'
        : widgetState.size === 'medium'
          ? 'large'
          : 'compact';
    onUpdateWidgetState({ size: nextSize });
  };

  const handleComposerDragOver = (e: React.DragEvent) => {
    if (
      e.dataTransfer.types.includes(BOARD_ELEMENT_DND_MIME) ||
      e.dataTransfer.types.includes('text/plain')
    ) {
      e.preventDefault();
      e.dataTransfer.dropEffect = 'link';
      setDragOverComposer(true);
    }
  };

  const handleComposerDrop = (e: React.DragEvent) => {
    e.preventDefault();
    setDragOverComposer(false);
    const raw = e.dataTransfer.getData(BOARD_ELEMENT_DND_MIME);
    if (raw) {
      try {
        const parsed = JSON.parse(raw) as unknown;
        if (Array.isArray(parsed)) {
          if (parsed.length > 0 && typeof parsed[0] === 'string') {
            const refs = onResolveDroppedIds(parsed as string[]);
            if (refs.length > 0) onDropBoardRefs(refs);
          } else {
            const refs = parsed as BoardElementReference[];
            if (refs.length > 0) onDropBoardRefs(refs);
          }
          return;
        }
      } catch {
        // Ignore malformed drop payload
      }
    }
    const text = e.dataTransfer.getData('text/plain');
    if (text && text.startsWith('atax-el:')) {
      const ids = text.replace(/^atax-el:/, '').split(',').filter(Boolean);
      const refs = onResolveDroppedIds(ids);
      if (refs.length > 0) onDropBoardRefs(refs);
    }
  };

  const isMinimized = widgetState.size === 'minimized';
  const showDropHighlight = dragOverComposer || isPointerDragOverComposer;

  return (
    <section
      aria-label="Agora mini chat widget"
      data-testid="agora-mini-chat-widget"
      data-board-chrome="true"
      onPointerDown={(e) => e.stopPropagation()}
      onWheel={(e) => e.stopPropagation()}
      style={{
        right: `${Math.max(12, widgetState.x)}px`,
        bottom: `${Math.max(12, widgetState.y)}px`,
      }}
      className={`fixed z-30 flex flex-col max-w-[calc(100vw-24px)] max-h-[calc(100vh-140px)] rounded-xl border border-white/[0.12] bg-[#090f1f]/68 text-slate-100 backdrop-blur-xl shadow-[0_16px_48px_rgba(0,0,0,0.52)] transition-shadow ${
        showDropHighlight ? 'ring-2 ring-sky-400/75 border-sky-400/60' : ''
      } ${SIZE_CLASSES[widgetState.size]}`}
    >
      {/* Movable Header Bar matching ATAX clock face widgets */}
      <div
        onPointerDown={handleHeaderDragStart}
        className="flex shrink-0 items-center justify-between gap-2 px-3 py-2 cursor-grab active:cursor-grabbing select-none border-b border-white/[0.07]"
      >
        <div className="flex items-center gap-2 min-w-0">
          <GripHorizontal className="w-3.5 h-3.5 text-white/35 shrink-0" aria-hidden="true" />
          {isGroup ? (
            <Hash className="w-3.5 h-3.5 text-indigo-300 shrink-0" aria-hidden="true" />
          ) : (
            <MessageSquare className="w-3.5 h-3.5 text-white/70 shrink-0" aria-hidden="true" />
          )}
          <div className="min-w-0">
            <h2 className="font-sans text-[11px] font-semibold tracking-[0.05em] uppercase text-white/88 leading-none truncate">
              {channelTitle || 'Agora Chat'}
            </h2>
            {!isMinimized && (
              <p className="mt-0.5 text-[10px] tabular-nums text-white/42 leading-none">
                {messages.length} msg · drag elements to prompt
              </p>
            )}
          </div>
        </div>

        <div className="flex items-center gap-0.5 shrink-0">
          {!isMinimized && (
            <button
              type="button"
              onClick={handleCycleSize}
              title="Resize chat widget"
              aria-label="Resize chat widget"
              className="inline-flex h-6 w-6 items-center justify-center rounded text-white/45 hover:bg-white/[0.08] hover:text-white transition-colors cursor-pointer"
            >
              {widgetState.size === 'large' ? (
                <Minimize2 className="w-3 h-3" />
              ) : (
                <Maximize2 className="w-3 h-3" />
              )}
            </button>
          )}
          <button
            type="button"
            onClick={() =>
              onUpdateWidgetState({ size: isMinimized ? 'compact' : 'minimized' })
            }
            title={isMinimized ? 'Expand chat widget' : 'Minimize chat widget'}
            aria-label={isMinimized ? 'Expand chat widget' : 'Minimize chat widget'}
            className="inline-flex h-6 w-6 items-center justify-center rounded text-white/45 hover:bg-white/[0.08] hover:text-white transition-colors cursor-pointer"
          >
            {isMinimized ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
          </button>
          <button
            type="button"
            onClick={onExpandToFullChat}
            title="Switch to full Chat view"
            aria-label="Open full chat view"
            className="rounded px-1.5 py-0.5 text-[10px] font-medium text-white/55 hover:bg-white/[0.08] hover:text-white transition-colors cursor-pointer"
          >
            Full
          </button>
        </div>
      </div>

      {/* Drop target banner when minimized */}
      {isMinimized && showDropHighlight && (
        <div
          data-board-chat-dropzone="true"
          onDragOver={handleComposerDragOver}
          onDragLeave={() => setDragOverComposer(false)}
          onDrop={handleComposerDrop}
          className="px-3 py-2 text-[11px] font-medium text-sky-200 bg-sky-500/15 text-center"
        >
          Release to attach element reference
        </div>
      )}

      {!isMinimized && (
        <>
          {/* Messages Feed */}
          <div className="flex-1 min-h-0 overflow-y-auto overscroll-contain px-2.5 py-2 space-y-2">
            {chatError && (
              <div className="flex items-start justify-between gap-2 rounded-md bg-rose-500/12 px-2.5 py-1.5 text-[11px] text-rose-200">
                <span className="min-w-0 break-words">{chatError}</span>
                <button type="button" onClick={onDismissError} className="shrink-0 text-rose-200/70 hover:text-white cursor-pointer">
                  <X className="w-3 h-3" />
                </button>
              </div>
            )}

            {loading && messages.length === 0 ? (
              <div className="flex h-full items-center justify-center gap-2 text-[11px] text-white/50">
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
                Loading messages…
              </div>
            ) : messages.length === 0 ? (
              <div className="flex h-full flex-col items-center justify-center px-3 text-center">
                <p className="text-[11px] text-white/60">No messages yet.</p>
                <p className="mt-1 text-[10px] text-white/38 leading-relaxed">
                  Drag shapes, arrows, or the browser frame into the typing field below and mention <span className="text-indigo-300">@model</span> to plan or generate flowcharts.
                </p>
              </div>
            ) : (
              messages.map((msg) => {
                const isOwner = msg.senderType === 'owner';
                const isAgent = msg.senderType === 'mcp_agent';
                const senderName = isOwner
                  ? msg.senderLabel || 'You'
                  : isAgent
                    ? msg.senderLabel || 'Agent'
                    : msg.senderLabel || 'Remote';
                const boardRefs = Array.isArray(msg.metadata?.boardRefs) ? msg.metadata!.boardRefs! : [];

                return (
                  <div
                    key={msg.id}
                    className={`group flex ${isOwner ? 'justify-end' : 'justify-start'}`}
                  >
                    <div
                      className={`max-w-[92%] rounded-lg px-2.5 py-2 border text-[12px] ${
                        isOwner
                          ? 'bg-white/[0.08] border-white/[0.12] text-white/95'
                          : isAgent
                            ? 'bg-indigo-500/[0.12] border-indigo-400/25 text-white/92'
                            : 'bg-white/[0.04] border-white/[0.08] text-white/88'
                      }`}
                    >
                      <div className="mb-1 flex items-center justify-between gap-2">
                        <span className="inline-flex items-center gap-1 text-[9.5px] font-mono uppercase tracking-wide text-white/60 truncate">
                          {isAgent && <Bot className="w-2.5 h-2.5 text-indigo-300 shrink-0" />}
                          {senderName}
                        </span>
                        <div className="flex items-center gap-1.5 shrink-0">
                          {onAnchorMessage && (
                            <button
                              type="button"
                              onClick={() => onAnchorMessage(msg)}
                              aria-label="Anchor context on this message"
                              className="opacity-0 group-hover:opacity-100 text-[9px] text-white/50 hover:text-indigo-300 cursor-pointer"
                            >
                              <CornerUpLeft className="w-2.5 h-2.5" />
                            </button>
                          )}
                          <span className="text-[9.5px] font-mono tabular-nums text-white/40">
                            {formatTime(msg.createdAt)}
                          </span>
                        </div>
                      </div>

                      {msg.metadata?.aiModel && (
                        <div className="mb-1">
                          <AiModelBadge
                            displayName={msg.metadata.aiModel.displayName || msg.metadata.aiModel.handle}
                            providerId={msg.metadata.aiModel.providerId}
                            contextWindow={msg.metadata.contextWindow}
                          />
                        </div>
                      )}

                      {boardRefs.length > 0 && (
                        <div className="mb-1.5 flex flex-wrap gap-1">
                          {boardRefs.map((ref) => (
                            <button
                              key={ref.id}
                              type="button"
                              onClick={() => onFocusBoardElement(ref.elementId, ref.boardId)}
                              title={`Focus "${ref.title}" on board`}
                              className="inline-flex items-center gap-1 rounded bg-sky-500/15 border border-sky-400/30 px-1.5 py-0.5 text-[10px] text-sky-100 hover:bg-sky-500/25 cursor-pointer"
                            >
                              {ref.elementKind === 'browser' ? (
                                <Globe className="w-2.5 h-2.5 shrink-0" />
                              ) : (
                                <Box className="w-2.5 h-2.5 shrink-0" />
                              )}
                              <span className="truncate max-w-[140px]">{ref.title}</span>
                            </button>
                          ))}
                        </div>
                      )}

                      <RichChatMessage
                        messageId={msg.id}
                        body={msg.body}
                        contentFormat={msg.contentFormat || msg.metadata?.contentFormat || 'markdown'}
                        polls={msg.metadata?.polls}
                        questionnaires={msg.metadata?.questionnaires}
                        mentionedEntities={msg.metadata?.mentionedEntities}
                        currentVoterId="owner:dashboard"
                        votingPollKey={votingPollKey}
                        submittingQuestionnaireKey={submittingQuestionnaireKey}
                        onVotePoll={onVotePoll}
                        onSubmitQuestionnaire={onSubmitQuestionnaire}
                        onSelectEntityMention={onSelectEntityMention}
                        onFocusBoardElement={(elementId, boardId) => onFocusBoardElement(elementId, boardId)}
                        onApplyBoardOps={(payload) => onApplyBoardOps(payload, msg.id)}
                        boardOpsApplied={appliedOpsMessageIds.has(msg.id)}
                        compact
                      />
                    </div>
                  </div>
                );
              })
            )}

            {thinkingModelLabel && (
              <div className="flex items-center gap-1.5 rounded-md bg-indigo-500/12 border border-indigo-400/25 px-2.5 py-1.5 text-[11px] text-indigo-200">
                <Loader2 className="w-3 h-3 animate-spin shrink-0" />
                <span className="truncate">{thinkingModelLabel} is analyzing board…</span>
              </div>
            )}

            <div ref={messagesEndRef} />
          </div>

          {/* Composer Drop Zone + Input */}
          <div
            data-board-chat-dropzone="true"
            data-testid="agora-mini-chat-dropzone"
            onDragOver={handleComposerDragOver}
            onDragLeave={() => setDragOverComposer(false)}
            onDrop={handleComposerDrop}
            className={`relative shrink-0 border-t transition-colors ${
              showDropHighlight
                ? 'border-sky-400/75 bg-sky-500/12'
                : 'border-white/[0.08] bg-white/[0.02]'
            }`}
          >
            {mentionOverlay}

            {showDropHighlight && (
              <div className="pointer-events-none px-3 pt-1.5 text-[10px] font-medium text-sky-200 flex items-center gap-1.5">
                <Layers className="w-3 h-3" />
                Drop board element(s) to reference in message
              </div>
            )}

            {/* Attached Board Element Chips + Model/Anchor Chips */}
            {(attachedBoardRefs.length > 0 || selectedModelLabel || replyAnchor) && (
              <div className="flex flex-wrap items-center gap-1 px-2.5 pt-2">
                {selectedModelLabel && (
                  <span className="inline-flex items-center gap-1 rounded bg-indigo-500/20 border border-indigo-400/35 px-1.5 py-0.5 text-[10px] text-indigo-100">
                    <Sparkles className="w-2.5 h-2.5" />
                    <span className="font-mono">{selectedModelLabel}</span>
                    {onClearModel && (
                      <button type="button" onClick={onClearModel} aria-label="Clear model" className="hover:text-white cursor-pointer">
                        <X className="w-2.5 h-2.5" />
                      </button>
                    )}
                  </span>
                )}
                {attachedBoardRefs.map((ref) => (
                  <span
                    key={ref.id}
                    data-testid={`mini-chat-board-ref-${ref.elementId}`}
                    className="inline-flex items-center gap-1 rounded bg-sky-500/18 border border-sky-400/40 px-1.5 py-0.5 text-[10px] text-sky-100"
                  >
                    <button
                      type="button"
                      onClick={() => onFocusBoardElement(ref.elementId, ref.boardId)}
                      className="inline-flex items-center gap-1 hover:underline cursor-pointer"
                    >
                      {ref.elementKind === 'browser' ? (
                        <Globe className="w-2.5 h-2.5 shrink-0" />
                      ) : (
                        <Box className="w-2.5 h-2.5 shrink-0" />
                      )}
                      <span className="truncate max-w-[120px]">{ref.title}</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => onRemoveBoardRef(ref.id)}
                      aria-label={`Remove reference ${ref.title}`}
                      className="hover:text-white cursor-pointer"
                    >
                      <X className="w-2.5 h-2.5" />
                    </button>
                  </span>
                ))}
                {replyAnchor && onClearReplyAnchor && (
                  <span className="inline-flex items-center gap-1 rounded bg-cyan-500/15 border border-cyan-400/30 px-1.5 py-0.5 text-[10px] text-cyan-100 max-w-full">
                    <CornerUpLeft className="w-2.5 h-2.5 shrink-0" />
                    <span className="truncate max-w-[150px]">{replyAnchor.body.slice(0, 32)}</span>
                    <button type="button" onClick={onClearReplyAnchor} aria-label="Clear anchor" className="cursor-pointer">
                      <X className="w-2.5 h-2.5" />
                    </button>
                  </span>
                )}
              </div>
            )}

            <form onSubmit={onSend} className="p-2 flex flex-col gap-1.5">
              <textarea
                ref={textareaRef}
                rows={2}
                value={draft}
                onChange={(e) => onDraftChange(e.target.value, e.target.selectionStart ?? e.target.value.length)}
                onKeyDown={onKeyDown}
                placeholder="Ask @model about dragged elements or request a flowchart…"
                disabled={sending}
                data-testid="agora-mini-chat-composer"
                data-board-chat-dropzone="true"
                className="w-full resize-none rounded-md border border-white/[0.10] bg-white/[0.04] px-2.5 py-1.5 text-xs text-white/92 placeholder:text-white/38 focus:border-sky-400/50 focus:outline-none"
              />
              <div className="flex items-center justify-between gap-1">
                <div className="flex items-center gap-0.5">
                  {onOpenModelPicker && (
                    <button
                      type="button"
                      onClick={onOpenModelPicker}
                      title="Mention @model"
                      aria-label="Mention AI model"
                      className="inline-flex h-7 w-7 items-center justify-center rounded text-white/55 hover:bg-white/[0.08] hover:text-indigo-200 cursor-pointer"
                    >
                      <AtSign className="w-3.5 h-3.5" />
                    </button>
                  )}
                  {onOpenEntityPicker && (
                    <button
                      type="button"
                      onClick={onOpenEntityPicker}
                      title="Reference Brain, Vision, Goal, or Task"
                      aria-label="Reference workspace entity"
                      className={`inline-flex h-7 w-7 items-center justify-center rounded cursor-pointer ${
                        selectedEntitiesCount > 0
                          ? 'bg-white/[0.10] text-sky-200'
                          : 'text-white/55 hover:bg-white/[0.08] hover:text-sky-200'
                      }`}
                    >
                      <Hash className="w-3.5 h-3.5" />
                    </button>
                  )}
                  <span className="ml-1 text-[10px] text-white/35 hidden sm:inline">
                    Drag elements here
                  </span>
                </div>
                <button
                  type="submit"
                  disabled={sending || (!draft.trim() && attachedBoardRefs.length === 0)}
                  data-testid="agora-mini-chat-send"
                  className="inline-flex h-7 items-center gap-1 rounded-md bg-white/90 hover:bg-white px-2.5 text-[11px] font-semibold text-[#0b1020] disabled:opacity-35 cursor-pointer transition-colors"
                >
                  {sending ? <Loader2 className="w-3 h-3 animate-spin" /> : <Send className="w-3 h-3" />}
                  Send
                </button>
              </div>
            </form>
          </div>
        </>
      )}
    </section>
  );
}
