import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft,
  AtSign,
  Bot,
  CornerUpLeft,
  Loader2,
  MessageSquare,
  Monitor,
  RefreshCw,
  Search,
  Send,
  Server,
  Smartphone,
  Sparkles,
  X,
} from 'lucide-react';
import type { LocalComputeWorkerRecord } from '../types/substrate';
import { useSubstrateEvents } from '../hooks/useSubstrateEvents';
import {
  AiModelBadge,
  RichChatMessage,
  type ChatPoll,
} from './RichChatMessage';

interface RemoteMessagingViewProps {
  refreshTick?: number;
  onLoadingChange?: (loading: boolean) => void;
}

interface RemoteMessageMetadata {
  contentFormat?: 'plain_text' | 'markdown' | 'html' | string;
  polls?: ChatPoll[];
  aiModel?: {
    handle?: string;
    modelId?: string;
    providerId?: string;
    displayName?: string;
    alias?: string | null;
  };
  replyToMessageId?: string;
  anchorMessageId?: string;
  contextWindow?: {
    priorCount?: number;
    forwardCount?: number;
  };
}

interface RemoteWorkerMessageItem {
  id: string;
  workerId: string;
  senderType: 'mcp_agent' | 'device_user' | 'owner' | string;
  senderLabel?: string;
  body: string;
  contentFormat?: 'plain_text' | 'markdown' | 'html' | string;
  metadata?: RemoteMessageMetadata;
  createdAt?: string;
}

interface ChatMentionModel {
  handle: string;
  modelId: string;
  providerId: string;
  providerLabel: string;
  displayName: string;
  shortName?: string;
  accountCount?: number;
  intelligenceScore?: number;
  isFreeTier?: boolean;
}

function getWorkerId(worker: LocalComputeWorkerRecord): string {
  return String(worker.worker_id || worker.hostname || '').trim();
}

function deduplicateWorkers(workers: LocalComputeWorkerRecord[]): LocalComputeWorkerRecord[] {
  const map = new Map<string, LocalComputeWorkerRecord>();
  for (const w of workers) {
    const id = getWorkerId(w);
    if (!id) continue;
    const existing = map.get(id);
    if (!existing) {
      map.set(id, w);
      continue;
    }
    const existingTs = Date.parse(String(existing.last_heartbeat_at || existing.updated_at || '')) || 0;
    const nextTs = Date.parse(String(w.last_heartbeat_at || w.updated_at || '')) || 0;
    if ((w.online && !existing.online) || nextTs > existingTs) {
      map.set(id, w);
    }
  }
  return Array.from(map.values());
}

function WorkerPlatformIcon({ platform, className }: { platform?: string; className?: string }) {
  const p = String(platform || '').toLowerCase();
  if (p.includes('android') || p.includes('ios')) {
    return <Smartphone className={className} />;
  }
  if (p.includes('darwin') || p.includes('mac') || p.includes('win')) {
    return <Monitor className={className} />;
  }
  return <Server className={className} />;
}

function formatShortTime(iso?: string): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

function formatSidebarTime(iso?: string): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const now = new Date();
  if (d.toDateString() === now.toDateString()) {
    return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  }
  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  if (d.toDateString() === yesterday.toDateString()) {
    return 'Yesterday';
  }
  return d.toLocaleDateString([], { month: 'short', day: 'numeric' });
}

function formatDateDivider(iso?: string): string {
  if (!iso) return 'Recent';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return 'Recent';
  const now = new Date();
  if (d.toDateString() === now.toDateString()) return 'Today';
  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  if (d.toDateString() === yesterday.toDateString()) return 'Yesterday';
  return d.toLocaleDateString([], { month: 'short', day: 'numeric', year: 'numeric' });
}

function detectActiveMentionQuery(text: string, caretPos: number): { start: number; query: string } | null {
  const before = text.slice(0, caretPos);
  const match = /(?:^|\s)@([A-Za-z0-9._:/-]*)$/.exec(before);
  if (!match) return null;
  const query = match[1] || '';
  const start = before.length - query.length - 1;
  return { start, query };
}

export function RemoteMessagingView({ refreshTick = 0, onLoadingChange }: RemoteMessagingViewProps) {
  const [workers, setWorkers] = useState<LocalComputeWorkerRecord[]>([]);
  const [workersLoading, setWorkersLoading] = useState(true);
  const [workersError, setWorkersError] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState('');

  const [selectedWorkerId, setSelectedWorkerId] = useState<string | null>(null);
  const [mobileShowChat, setMobileShowChat] = useState(false);

  const [messagesByWorker, setMessagesByWorker] = useState<Record<string, RemoteWorkerMessageItem[]>>({});
  const [unreadWorkerIds, setUnreadWorkerIds] = useState<Record<string, boolean>>({});
  const [chatLoading, setChatLoading] = useState(false);
  const [chatError, setChatError] = useState<string | null>(null);

  const [draft, setDraft] = useState('');
  const [sending, setSending] = useState(false);
  const [thinkingModelLabel, setThinkingModelLabel] = useState<string | null>(null);

  // @model mention state
  const [availableModels, setAvailableModels] = useState<ChatMentionModel[]>([]);
  const [modelsLoading, setModelsLoading] = useState(false);
  const [selectedModel, setSelectedModel] = useState<ChatMentionModel | null>(null);
  const [mentionTrigger, setMentionTrigger] = useState<{ start: number; query: string } | null>(null);
  const [mentionPickerOpen, setMentionPickerOpen] = useState(false);
  const [mentionHighlightIdx, setMentionHighlightIdx] = useState(0);

  // Reply / historical context anchor (for 10-prior & 10-forward AI context)
  const [replyAnchor, setReplyAnchor] = useState<RemoteWorkerMessageItem | null>(null);
  const [votingPollKey, setVotingPollKey] = useState<string | null>(null);

  const messagesEndRef = useRef<HTMLDivElement | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const selectedWorkerIdRef = useRef<string | null>(null);
  selectedWorkerIdRef.current = selectedWorkerId;

  const loadMentionModels = useCallback(async () => {
    setModelsLoading(true);
    try {
      const res = await fetch('/api/substrate/remote-worker-messages/models?limit=100', {
        cache: 'no-store',
      });
      const payload = await res.json().catch(() => ({}));
      if (res.ok && Array.isArray(payload?.models)) {
        setAvailableModels(payload.models);
      }
    } catch {
      // Keep existing list on transient failure
    } finally {
      setModelsLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadMentionModels();
  }, [loadMentionModels, refreshTick]);

  const fetchMessagesForWorker = useCallback(async (workerId: string, opts?: { silent?: boolean }) => {
    if (!workerId) return;
    if (!opts?.silent) {
      setChatLoading(true);
      setChatError(null);
    }
    try {
      const res = await fetch(
        `/api/substrate/remote-worker-messages?workerId=${encodeURIComponent(workerId)}&limit=100`,
        { cache: 'no-store' }
      );
      const payload = await res.json().catch(() => ({}));
      if (!res.ok) {
        if (!opts?.silent) {
          setChatError(payload?.error || `Failed to load messages (HTTP ${res.status})`);
        }
        return;
      }
      const list: RemoteWorkerMessageItem[] = Array.isArray(payload?.messages) ? payload.messages : [];
      setMessagesByWorker((prev) => ({ ...prev, [workerId]: list }));
    } catch (err) {
      if (!opts?.silent) {
        setChatError(err instanceof Error ? err.message : 'Unable to load worker messages');
      }
    } finally {
      if (!opts?.silent) {
        setChatLoading(false);
      }
    }
  }, []);

  const loadWorkers = useCallback(async () => {
    setWorkersLoading(true);
    onLoadingChange?.(true);
    try {
      const res = await fetch('/api/substrate/remote-compute-environments', { cache: 'no-store' });
      const payload = await res.json().catch(() => ({}));
      if (!res.ok) {
        setWorkers([]);
        setWorkersError(payload?.error || `Failed to load remote workers (HTTP ${res.status})`);
      } else if (Array.isArray(payload?.workers)) {
        const deduped = deduplicateWorkers(payload.workers);
        setWorkers(deduped);
        setWorkersError(null);

        if (!selectedWorkerIdRef.current && deduped.length > 0) {
          const firstOnline = deduped.find((w) => w.online) || deduped[0];
          const firstId = getWorkerId(firstOnline);
          if (firstId) setSelectedWorkerId(firstId);
        }

        const idsToPrefetch = deduped.map(getWorkerId).filter(Boolean).slice(0, 12);
        await Promise.allSettled(
          idsToPrefetch.map((id) => fetchMessagesForWorker(id, { silent: true }))
        );
      } else {
        setWorkers([]);
        setWorkersError(payload?.error || 'ATAX Remote registry unavailable.');
      }
    } catch {
      setWorkers([]);
      setWorkersError('ATAX Remote registry unavailable.');
    } finally {
      setWorkersLoading(false);
      onLoadingChange?.(false);
    }
  }, [fetchMessagesForWorker, onLoadingChange]);

  useEffect(() => {
    void loadWorkers();
  }, [loadWorkers, refreshTick]);

  useEffect(() => {
    if (!selectedWorkerId) return;
    setUnreadWorkerIds((prev) => {
      if (!prev[selectedWorkerId]) return prev;
      const next = { ...prev };
      delete next[selectedWorkerId];
      return next;
    });
    setReplyAnchor(null);
    void fetchMessagesForWorker(selectedWorkerId);
  }, [selectedWorkerId, fetchMessagesForWorker]);

  useSubstrateEvents({
    tables: ['atax_local_workers', 'atax_remote_messages'],
    onEvent: (event) => {
      const table = String((event as { table?: string })?.table || '');
      if (table === 'atax_local_workers') {
        void loadWorkers();
        return;
      }
      const activeId = selectedWorkerIdRef.current;
      if (activeId) {
        void fetchMessagesForWorker(activeId, { silent: true });
      }
      const rowWorkerId = String(
        (event as { record?: { worker_id?: string }; payload?: { worker_id?: string } })?.record?.worker_id ||
          (event as { payload?: { worker_id?: string } })?.payload?.worker_id ||
          ''
      ).trim();
      if (rowWorkerId && rowWorkerId !== activeId) {
        setUnreadWorkerIds((prev) => ({ ...prev, [rowWorkerId]: true }));
        void fetchMessagesForWorker(rowWorkerId, { silent: true });
      }
    },
  });

  const sortedFilteredWorkers = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return [...workers]
      .filter((w) => {
        if (!q) return true;
        const hay = `${w.hostname || ''} ${w.worker_id || ''} ${w.platform || ''} ${w.arch || ''}`.toLowerCase();
        return hay.includes(q);
      })
      .sort((a, b) => {
        const aId = getWorkerId(a);
        const bId = getWorkerId(b);
        const aMsgs = messagesByWorker[aId] || [];
        const bMsgs = messagesByWorker[bId] || [];
        const aLast = aMsgs.length > 0 ? Date.parse(aMsgs[aMsgs.length - 1]?.createdAt || '') || 0 : 0;
        const bLast = bMsgs.length > 0 ? Date.parse(bMsgs[bMsgs.length - 1]?.createdAt || '') || 0 : 0;
        if (aLast !== bLast) return bLast - aLast;
        if (Boolean(a.online) !== Boolean(b.online)) return a.online ? -1 : 1;
        return (a.hostname || aId).localeCompare(b.hostname || bId);
      });
  }, [workers, searchQuery, messagesByWorker]);

  const selectedWorker = useMemo(
    () => workers.find((w) => getWorkerId(w) === selectedWorkerId) || null,
    [workers, selectedWorkerId]
  );

  const activeMessages = useMemo(
    () => (selectedWorkerId ? messagesByWorker[selectedWorkerId] || [] : []),
    [messagesByWorker, selectedWorkerId]
  );

  const filteredMentionModels = useMemo(() => {
    const q = (mentionTrigger?.query || '').trim().toLowerCase();
    if (!q) return availableModels.slice(0, 12);
    return availableModels
      .filter((m) => {
        const hay = `${m.handle} ${m.displayName} ${m.modelId} ${m.providerId} ${m.providerLabel}`.toLowerCase();
        return hay.includes(q);
      })
      .slice(0, 12);
  }, [availableModels, mentionTrigger]);

  useEffect(() => {
    setMentionHighlightIdx(0);
  }, [mentionTrigger?.query, mentionPickerOpen]);

  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [activeMessages.length, selectedWorkerId, thinkingModelLabel]);

  const handleSelectWorker = (workerId: string) => {
    setSelectedWorkerId(workerId);
    setMobileShowChat(true);
    setChatError(null);
    setTimeout(() => textareaRef.current?.focus(), 60);
  };

  const applySelectedMention = (model: ChatMentionModel) => {
    setSelectedModel(model);
    if (mentionTrigger && textareaRef.current) {
      const caret = textareaRef.current.selectionStart ?? draft.length;
      const before = draft.slice(0, mentionTrigger.start);
      const after = draft.slice(caret);
      const inserted = `@${model.handle} `;
      const next = `${before}${inserted}${after}`;
      setDraft(next);
      setTimeout(() => {
        if (textareaRef.current) {
          const nextPos = before.length + inserted.length;
          textareaRef.current.focus();
          textareaRef.current.setSelectionRange(nextPos, nextPos);
        }
      }, 20);
    } else {
      const prefix = `@${model.handle} `;
      setDraft((prev) => (prev.includes(`@${model.handle}`) ? prev : `${prefix}${prev}`));
      setTimeout(() => textareaRef.current?.focus(), 20);
    }
    setMentionTrigger(null);
    setMentionPickerOpen(false);
  };

  const handleDraftChange = (e: React.ChangeEvent<HTMLTextAreaElement>) => {
    const nextVal = e.target.value;
    const caret = e.target.selectionStart ?? nextVal.length;
    setDraft(nextVal);
    const detected = detectActiveMentionQuery(nextVal, caret);
    setMentionTrigger(detected);
    setMentionPickerOpen(Boolean(detected));
  };

  const handleVotePoll = async (messageId: string, pollId: string, optionId: string) => {
    if (!selectedWorkerId) return;
    const key = `${messageId}:${pollId}:${optionId}`;
    setVotingPollKey(key);
    try {
      const res = await fetch('/api/substrate/remote-worker-messages/poll-vote', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          workerId: selectedWorkerId,
          messageId,
          pollId,
          optionId,
          voterId: 'owner:dashboard',
          voterLabel: 'ATAX Dashboard',
        }),
      });
      const payload = await res.json().catch(() => ({}));
      if (!res.ok) {
        setChatError(payload?.error || `Failed to vote on poll (HTTP ${res.status})`);
        return;
      }
      if (payload?.message) {
        setMessagesByWorker((prev) => {
          const existing = prev[selectedWorkerId] || [];
          return {
            ...prev,
            [selectedWorkerId]: existing.map((m) => (m.id === payload.message.id ? payload.message : m)),
          };
        });
      }
    } catch (err) {
      setChatError(err instanceof Error ? err.message : 'Unable to record poll vote');
    } finally {
      setVotingPollKey(null);
    }
  };

  const handleSend = async (e?: React.FormEvent) => {
    e?.preventDefault();
    const targetId = selectedWorkerId;
    const text = draft.trim();
    if (!targetId || !text || sending) return;

    const inlineMention = /(?:^|\s)@([A-Za-z0-9._:/-]{2,128})/.exec(text);
    const activeModel =
      selectedModel ||
      (inlineMention
        ? availableModels.find(
            (m) =>
              m.handle.toLowerCase() === inlineMention[1].toLowerCase() ||
              m.modelId.toLowerCase() === inlineMention[1].toLowerCase()
          ) || null
        : null);

    setSending(true);
    setChatError(null);
    setMentionPickerOpen(false);
    setMentionTrigger(null);
    if (activeModel || inlineMention) {
      setThinkingModelLabel(activeModel ? `@${activeModel.handle}` : `@${inlineMention?.[1]}`);
    }

    try {
      const res = await fetch('/api/substrate/remote-worker-messages', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          workerId: targetId,
          body: text,
          senderLabel: 'ATAX Dashboard',
          contentFormat: 'markdown',
          ...(selectedModel
            ? {
                mentionModelId: selectedModel.modelId,
                mentionProviderId: selectedModel.providerId,
              }
            : {}),
          ...(replyAnchor
            ? {
                replyToMessageId: replyAnchor.id,
                anchorMessageId: replyAnchor.id,
              }
            : {}),
        }),
      });
      const payload = await res.json().catch(() => ({}));
      if (!res.ok) {
        setChatError(payload?.error || `Failed to send message (HTTP ${res.status})`);
        return;
      }
      setDraft('');
      setSelectedModel(null);
      setReplyAnchor(null);

      if (payload?.aiError) {
        setChatError(String(payload.aiError));
      }

      if (payload?.message || payload?.aiReply) {
        setMessagesByWorker((prev) => {
          const next = [...(prev[targetId] || [])];
          if (payload?.message && !next.some((m) => m.id === payload.message.id)) {
            next.push(payload.message);
          }
          if (payload?.aiReply && !next.some((m) => m.id === payload.aiReply.id)) {
            next.push(payload.aiReply);
          }
          return { ...prev, [targetId]: next };
        });
      } else {
        await fetchMessagesForWorker(targetId, { silent: true });
      }
    } catch (err) {
      setChatError(err instanceof Error ? err.message : 'Unable to send message');
    } finally {
      setSending(false);
      setThinkingModelLabel(null);
    }
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (mentionPickerOpen && filteredMentionModels.length > 0) {
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        setMentionHighlightIdx((prev) => (prev + 1) % filteredMentionModels.length);
        return;
      }
      if (e.key === 'ArrowUp') {
        e.preventDefault();
        setMentionHighlightIdx((prev) => (prev - 1 + filteredMentionModels.length) % filteredMentionModels.length);
        return;
      }
      if (e.key === 'Enter' || e.key === 'Tab') {
        e.preventDefault();
        const chosen = filteredMentionModels[mentionHighlightIdx] || filteredMentionModels[0];
        if (chosen) applySelectedMention(chosen);
        return;
      }
      if (e.key === 'Escape') {
        e.preventDefault();
        setMentionPickerOpen(false);
        setMentionTrigger(null);
        return;
      }
    }

    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      void handleSend();
    }
  };

  const onlineCount = useMemo(() => workers.filter((w) => w.online).length, [workers]);

  return (
    <div className="h-full w-full flex flex-col bg-[var(--atax-theme-canvas)] text-[var(--atax-theme-text)] overflow-hidden">
      {/* Main Split Messaging Layout */}
      <div className="flex-1 min-h-0 flex overflow-hidden">
        {/* Left Sidebar: Worker Conversations List */}
        <aside
          className={`${
            mobileShowChat ? 'hidden md:flex' : 'flex'
          } w-full md:w-80 lg:w-96 shrink-0 flex-col border-r border-[var(--atax-theme-node-border)] bg-[var(--atax-theme-canvas-panel)]`}
        >
          {/* Sidebar Header */}
          <div className="p-3.5 border-b border-[var(--atax-theme-node-border)] space-y-2.5">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 min-w-0">
                <MessageSquare className="w-4 h-4 text-[var(--atax-theme-accent)] shrink-0" />
                <h1 className="font-display text-sm font-bold uppercase tracking-wider text-[var(--atax-theme-node-text)] truncate">
                  ATAX Messaging
                </h1>
              </div>
              <div className="flex items-center gap-1.5 shrink-0">
                <span className="text-[10px] font-mono px-2 py-0.5 rounded-xs border border-[var(--atax-theme-node-border)] text-[var(--atax-theme-text)]/75">
                  {onlineCount}/{workers.length} online
                </span>
                <button
                  type="button"
                  onClick={() => {
                    void loadWorkers();
                    void loadMentionModels();
                  }}
                  title="Refresh workers & AI models"
                  className="p-1.5 rounded-xs border border-[var(--atax-theme-node-border)] text-[var(--atax-theme-text)] hover:text-[var(--atax-theme-accent)] hover:border-[var(--atax-theme-accent)] transition-colors cursor-pointer"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${workersLoading ? 'animate-spin' : ''}`} />
                </button>
              </div>
            </div>

            {/* Search Input */}
            <div className="relative">
              <Search className="w-3.5 h-3.5 text-[var(--atax-theme-text)]/50 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search remote workers…"
                className="w-full pl-8 pr-3 py-1.5 text-xs bg-[var(--atax-theme-canvas)] border border-[var(--atax-theme-node-border)] rounded-xs text-[var(--atax-theme-node-text)] placeholder:text-[var(--atax-theme-text)]/45 focus:outline-none focus:border-[var(--atax-theme-accent)]"
              />
            </div>

            {/* Model readiness strip */}
            <div className="flex items-center justify-between text-[10px] font-mono text-[var(--atax-theme-text)]/65">
              <span className="inline-flex items-center gap-1">
                <Sparkles className="w-3 h-3 text-indigo-400" />
                Type <span className="text-indigo-300">@model</span> in chat to summon AI
              </span>
              <span>{modelsLoading ? '…' : `${availableModels.length} models`}</span>
            </div>
          </div>

          {/* Conversations List */}
          <div className="flex-1 overflow-y-auto divide-y divide-[var(--atax-theme-node-border)]/50">
            {workersError && (
              <div className="p-3 m-3 text-xs font-mono text-rose-300 bg-rose-500/10 border border-rose-500/30 rounded-xs">
                {workersError}
              </div>
            )}

            {workersLoading && workers.length === 0 && (
              <div className="p-6 flex items-center justify-center gap-2 text-xs text-[var(--atax-theme-text)]/70">
                <Loader2 className="w-4 h-4 animate-spin text-[var(--atax-theme-accent)]" />
                Loading ATAX Remote workers…
              </div>
            )}

            {!workersLoading && sortedFilteredWorkers.length === 0 && (
              <div className="p-6 text-center space-y-1.5">
                <p className="text-xs font-mono text-[var(--atax-theme-text)]/70">
                  {workers.length === 0 ? 'No ATAX Remote devices paired yet.' : 'No workers match your search.'}
                </p>
                <p className="text-[11px] text-[var(--atax-theme-text)]/50">
                  Pair an Android, iOS, macOS, or Linux worker to chat with it and summon LLMs.
                </p>
              </div>
            )}

            {sortedFilteredWorkers.map((worker) => {
              const id = getWorkerId(worker);
              const isSelected = id === selectedWorkerId;
              const msgs = messagesByWorker[id] || [];
              const lastMsg = msgs.length > 0 ? msgs[msgs.length - 1] : null;
              const hasUnread = Boolean(unreadWorkerIds[id]);
              const displayName = worker.hostname || id;
              const preview = lastMsg
                ? `${lastMsg.senderType === 'owner' ? 'You: ' : lastMsg.senderType === 'mcp_agent' ? 'AI: ' : ''}${lastMsg.body}`
                : worker.online
                ? 'Ready — tap to chat or @mention a model'
                : 'Offline · 30-day message history';

              return (
                <button
                  key={id}
                  type="button"
                  onClick={() => handleSelectWorker(id)}
                  data-testid={`remote-chat-worker-${id}`}
                  className={`w-full text-left px-3.5 py-3 flex items-center gap-3 transition-colors cursor-pointer ${
                    isSelected
                      ? 'bg-[var(--atax-theme-accent)]/15 border-l-2 border-l-[var(--atax-theme-accent)]'
                      : 'hover:bg-[var(--atax-theme-canvas)]/60 border-l-2 border-l-transparent'
                  }`}
                >
                  <div className="relative shrink-0">
                    <div className="w-10 h-10 rounded-full bg-[var(--atax-theme-canvas)] border border-[var(--atax-theme-node-border)] flex items-center justify-center text-[var(--atax-theme-node-text)]">
                      <WorkerPlatformIcon platform={worker.platform} className="w-4 h-4" />
                    </div>
                    <span
                      className={`absolute bottom-0 right-0 w-2.5 h-2.5 rounded-full border-2 border-[var(--atax-theme-canvas-panel)] ${
                        worker.online ? 'bg-emerald-400' : 'bg-zinc-500'
                      }`}
                    />
                  </div>

                  <div className="min-w-0 flex-1">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-semibold text-[var(--atax-theme-node-text)] truncate">
                        {displayName}
                      </span>
                      <span className="text-[10px] font-mono text-[var(--atax-theme-text)]/55 shrink-0">
                        {formatSidebarTime(lastMsg?.createdAt)}
                      </span>
                    </div>
                    <div className="flex items-center justify-between gap-2 mt-0.5">
                      <p className="text-[11px] text-[var(--atax-theme-text)]/70 truncate">
                        {preview}
                      </p>
                      {hasUnread && (
                        <span className="w-2 h-2 rounded-full bg-[var(--atax-theme-accent)] shrink-0" />
                      )}
                    </div>
                  </div>
                </button>
              );
            })}
          </div>
        </aside>

        {/* Right Pane: Active Chat Window */}
        <section
          className={`${
            mobileShowChat ? 'flex' : 'hidden md:flex'
          } flex-1 flex-col min-w-0 bg-[var(--atax-theme-canvas)]`}
        >
          {!selectedWorker ? (
            <div className="flex-1 flex flex-col items-center justify-center p-8 text-center">
              <div className="w-12 h-12 rounded-full border border-[var(--atax-theme-node-border)] bg-[var(--atax-theme-canvas-panel)] flex items-center justify-center mb-3 text-[var(--atax-theme-accent)]">
                <MessageSquare className="w-5 h-5" />
              </div>
              <h2 className="font-display text-sm font-bold uppercase tracking-wider text-[var(--atax-theme-node-text)]">
                Select a Worker Chat
              </h2>
              <p className="text-xs text-[var(--atax-theme-text)]/65 mt-1 max-w-sm">
                Choose any connected Mac, Linux, iOS, or Android ATAX Remote worker on the left to chat directly or type <span className="font-mono text-indigo-300">@model</span> to bring registered LLMs into the thread.
              </p>
            </div>
          ) : (
            <>
              {/* Chat Header */}
              <div className="px-4 py-3 border-b border-[var(--atax-theme-node-border)] bg-[var(--atax-theme-canvas-panel)] flex items-center justify-between gap-3 shrink-0">
                <div className="flex items-center gap-3 min-w-0">
                  <button
                    type="button"
                    onClick={() => setMobileShowChat(false)}
                    className="md:hidden p-1.5 rounded-xs border border-[var(--atax-theme-node-border)] text-[var(--atax-theme-text)] cursor-pointer"
                    aria-label="Back to workers list"
                  >
                    <ArrowLeft className="w-4 h-4" />
                  </button>
                  <div className="relative shrink-0">
                    <div className="w-9 h-9 rounded-full bg-[var(--atax-theme-canvas)] border border-[var(--atax-theme-node-border)] flex items-center justify-center text-[var(--atax-theme-node-text)]">
                      <WorkerPlatformIcon platform={selectedWorker.platform} className="w-4 h-4" />
                    </div>
                    <span
                      className={`absolute bottom-0 right-0 w-2.5 h-2.5 rounded-full border-2 border-[var(--atax-theme-canvas-panel)] ${
                        selectedWorker.online ? 'bg-emerald-400' : 'bg-zinc-500'
                      }`}
                    />
                  </div>
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <h2 className="text-sm font-semibold text-[var(--atax-theme-node-text)] truncate">
                        {selectedWorker.hostname || getWorkerId(selectedWorker)}
                      </h2>
                      <span
                        className={`text-[10px] font-mono uppercase px-1.5 py-0.5 rounded-xs border ${
                          selectedWorker.online
                            ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-300'
                            : 'border-zinc-500/40 bg-zinc-500/10 text-zinc-400'
                        }`}
                      >
                        {selectedWorker.online ? selectedWorker.status || 'online' : 'offline'}
                      </span>
                    </div>
                    <p className="text-[11px] font-mono text-[var(--atax-theme-text)]/60 truncate">
                      {getWorkerId(selectedWorker)} · Markdown, HTML & Polls · @LLM reads 10 prior / 10 forward
                    </p>
                  </div>
                </div>

                <button
                  type="button"
                  onClick={() => selectedWorkerId && void fetchMessagesForWorker(selectedWorkerId)}
                  title="Refresh conversation"
                  className="p-1.5 rounded-xs border border-[var(--atax-theme-node-border)] text-[var(--atax-theme-text)] hover:text-[var(--atax-theme-accent)] hover:border-[var(--atax-theme-accent)] transition-colors cursor-pointer shrink-0"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${chatLoading ? 'animate-spin' : ''}`} />
                </button>
              </div>

              {/* Message Thread */}
              <div className="flex-1 overflow-y-auto px-4 sm:px-6 py-4 space-y-3">
                {chatError && (
                  <div className="p-3 text-xs font-mono text-rose-300 bg-rose-500/10 border border-rose-500/30 rounded-xs flex items-center justify-between gap-2">
                    <span>{chatError}</span>
                    <button
                      type="button"
                      onClick={() => setChatError(null)}
                      className="text-rose-200 hover:text-white cursor-pointer"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  </div>
                )}

                {chatLoading && activeMessages.length === 0 ? (
                  <div className="h-full flex items-center justify-center gap-2 text-xs text-[var(--atax-theme-text)]/65">
                    <Loader2 className="w-4 h-4 animate-spin text-[var(--atax-theme-accent)]" />
                    Loading conversation…
                  </div>
                ) : activeMessages.length === 0 ? (
                  <div className="h-full flex flex-col items-center justify-center text-center py-12">
                    <p className="text-xs font-mono text-[var(--atax-theme-text)]/60">
                      No messages in the last 30 days with {selectedWorker.hostname || getWorkerId(selectedWorker)}.
                    </p>
                    <p className="text-[11px] text-[var(--atax-theme-text)]/45 mt-1">
                      Chat with this device or type <span className="font-mono text-indigo-300">@</span> to ask any registered AI model.
                    </p>
                  </div>
                ) : (
                  activeMessages.map((msg, idx) => {
                    const isOwner = msg.senderType === 'owner';
                    const isMcpAgent = msg.senderType === 'mcp_agent';
                    const isOutgoing = isOwner;
                    const prevMsg = idx > 0 ? activeMessages[idx - 1] : null;
                    const currDay = formatDateDivider(msg.createdAt);
                    const prevDay = prevMsg ? formatDateDivider(prevMsg.createdAt) : null;
                    const showDateDivider = currDay !== prevDay;

                    const senderTitle = isOwner
                      ? msg.senderLabel || 'You'
                      : isMcpAgent
                      ? msg.senderLabel || 'ATAX AI'
                      : msg.senderLabel || selectedWorker.hostname || 'Remote Worker';

                    const contentFormat =
                      msg.contentFormat || msg.metadata?.contentFormat || 'markdown';
                    const polls = Array.isArray(msg.metadata?.polls) ? msg.metadata?.polls : [];
                    const aiModel = msg.metadata?.aiModel;
                    const contextWindow = msg.metadata?.contextWindow;
                    const isAnchorTarget = replyAnchor?.id === msg.id;

                    return (
                      <React.Fragment key={msg.id}>
                        {showDateDivider && (
                          <div className="flex items-center justify-center my-2">
                            <span className="px-2.5 py-0.5 text-[10px] font-mono uppercase tracking-wider rounded-full bg-[var(--atax-theme-canvas-panel)] border border-[var(--atax-theme-node-border)] text-[var(--atax-theme-text)]/65">
                              {currDay}
                            </span>
                          </div>
                        )}
                        <div className={`group flex ${isOutgoing ? 'justify-end' : 'justify-start'}`}>
                          <div
                            className={`max-w-[88%] sm:max-w-[76%] rounded-xl px-3.5 py-2.5 border shadow-xs transition ${
                              isAnchorTarget
                                ? 'ring-2 ring-indigo-400/70'
                                : ''
                            } ${
                              isOwner
                                ? 'bg-[var(--atax-theme-accent)]/15 border-[var(--atax-theme-accent)]/40 text-[var(--atax-theme-node-text)] rounded-br-xs'
                                : isMcpAgent
                                ? 'bg-indigo-950/35 border-indigo-400/35 text-[var(--atax-theme-node-text)] rounded-bl-xs'
                                : 'bg-[var(--atax-theme-canvas-panel)] border-[var(--atax-theme-node-border)] text-[var(--atax-theme-node-text)] rounded-bl-xs'
                            }`}
                          >
                            <div className="flex items-center justify-between gap-2 mb-1.5 flex-wrap">
                              <div className="flex items-center gap-1.5 min-w-0 flex-wrap">
                                <span className="inline-flex items-center gap-1 text-[10px] font-mono uppercase tracking-wide text-[var(--atax-theme-text)]/75">
                                  {isMcpAgent && <Bot className="w-3 h-3 text-indigo-300" />}
                                  {senderTitle}
                                </span>
                                {aiModel && (
                                  <AiModelBadge
                                    displayName={aiModel.displayName || aiModel.handle}
                                    providerId={aiModel.providerId}
                                    contextWindow={contextWindow}
                                  />
                                )}
                              </div>
                              <div className="flex items-center gap-2 shrink-0">
                                <button
                                  type="button"
                                  onClick={() => {
                                    setReplyAnchor(msg);
                                    textareaRef.current?.focus();
                                  }}
                                  title="Reply or anchor @model context on this message (reads 10 prior & 10 forward)"
                                  className="opacity-0 group-hover:opacity-100 focus:opacity-100 inline-flex items-center gap-1 text-[10px] font-mono text-[var(--atax-theme-text)]/65 hover:text-indigo-300 transition cursor-pointer"
                                >
                                  <CornerUpLeft className="w-3 h-3" />
                                  Anchor
                                </button>
                                <span className="text-[10px] font-mono text-[var(--atax-theme-text)]/50">
                                  {formatShortTime(msg.createdAt)}
                                </span>
                              </div>
                            </div>

                            <RichChatMessage
                              messageId={msg.id}
                              body={msg.body}
                              contentFormat={contentFormat}
                              polls={polls}
                              currentVoterId="owner:dashboard"
                              votingPollKey={votingPollKey}
                              onVotePoll={(mId, pId, oId) => void handleVotePoll(mId, pId, oId)}
                              isOwnBubble={false}
                            />
                          </div>
                        </div>
                      </React.Fragment>
                    );
                  })
                )}

                {thinkingModelLabel && (
                  <div className="flex justify-start">
                    <div className="rounded-xl px-3.5 py-2.5 border border-indigo-400/35 bg-indigo-950/35 text-indigo-200 text-xs inline-flex items-center gap-2">
                      <Loader2 className="w-3.5 h-3.5 animate-spin text-indigo-300" />
                      <span>
                        <span className="font-mono font-semibold">{thinkingModelLabel}</span> is reading 10 prior &amp; 10 forward messages…
                      </span>
                    </div>
                  </div>
                )}

                <div ref={messagesEndRef} />
              </div>

              {/* Message Composer + @Model Autosuggestions */}
              <div className="relative border-t border-[var(--atax-theme-node-border)] bg-[var(--atax-theme-canvas-panel)] shrink-0">
                {/* @Model Autocomplete Popover */}
                {mentionPickerOpen && (
                  <div
                    data-testid="remote-messaging-model-suggestions"
                    className="absolute bottom-full left-3 right-3 sm:left-4 sm:right-auto sm:w-[28rem] mb-2 rounded-xl border border-indigo-400/40 bg-slate-950/95 backdrop-blur-md shadow-2xl overflow-hidden z-30"
                  >
                    <div className="px-3 py-2 border-b border-slate-800 flex items-center justify-between text-[11px] text-slate-300">
                      <span className="inline-flex items-center gap-1.5 font-semibold">
                        <Sparkles className="w-3.5 h-3.5 text-indigo-400" />
                        Mention a Registered AI Model
                      </span>
                      <span className="text-[10px] font-mono text-slate-400">
                        ↑↓ navigate · Enter select · Esc close
                      </span>
                    </div>
                    <div className="max-h-64 overflow-y-auto divide-y divide-slate-800/70">
                      {filteredMentionModels.length === 0 ? (
                        <div className="px-3 py-4 text-xs text-slate-400 text-center">
                          No matching models found. Check Tab 4 provider connections.
                        </div>
                      ) : (
                        filteredMentionModels.map((model, idx) => {
                          const isHighlighted = idx === mentionHighlightIdx;
                          return (
                            <button
                              key={`${model.providerId}:${model.modelId}`}
                              type="button"
                              onMouseDown={(ev) => {
                                ev.preventDefault();
                                applySelectedMention(model);
                              }}
                              onMouseEnter={() => setMentionHighlightIdx(idx)}
                              className={`w-full text-left px-3 py-2 flex items-center justify-between gap-2 transition cursor-pointer ${
                                isHighlighted ? 'bg-indigo-500/20 text-white' : 'text-slate-200 hover:bg-slate-900'
                              }`}
                            >
                              <div className="min-w-0">
                                <div className="text-xs font-semibold truncate">
                                  {model.displayName}
                                </div>
                                <div className="text-[10.5px] font-mono text-indigo-300 truncate">
                                  @{model.handle}
                                </div>
                              </div>
                              <div className="flex items-center gap-1.5 shrink-0">
                                <span className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-slate-800 text-slate-300 border border-slate-700">
                                  {model.providerLabel}
                                </span>
                                {model.isFreeTier && (
                                  <span className="text-[9.5px] font-mono px-1 py-0.5 rounded bg-emerald-500/15 text-emerald-300 border border-emerald-500/30">
                                    FREE
                                  </span>
                                )}
                              </div>
                            </button>
                          );
                        })
                      )}
                    </div>
                  </div>
                )}

                {/* Active Reply/Anchor or Selected Model Chips */}
                {(replyAnchor || selectedModel) && (
                  <div className="px-3 pt-2.5 flex flex-wrap items-center gap-2">
                    {selectedModel && (
                      <span className="inline-flex items-center gap-1.5 px-2 py-1 rounded-full text-[11px] bg-indigo-500/20 text-indigo-200 border border-indigo-400/35">
                        <Sparkles className="w-3 h-3 text-indigo-300" />
                        <span className="font-mono">@{selectedModel.handle}</span>
                        <span className="opacity-70">({selectedModel.providerLabel})</span>
                        <button
                          type="button"
                          onClick={() => setSelectedModel(null)}
                          className="hover:text-white cursor-pointer"
                          aria-label="Clear selected model"
                        >
                          <X className="w-3 h-3" />
                        </button>
                      </span>
                    )}
                    {replyAnchor && (
                      <span className="inline-flex items-center gap-1.5 px-2 py-1 rounded-full text-[11px] bg-cyan-500/15 text-cyan-200 border border-cyan-400/30 max-w-full">
                        <CornerUpLeft className="w-3 h-3 shrink-0" />
                        <span className="truncate max-w-[260px]">
                          Anchor: {replyAnchor.senderLabel || replyAnchor.senderType} — “{replyAnchor.body.slice(0, 48)}”
                        </span>
                        <span className="text-[10px] opacity-70 shrink-0">(10 prior / 10 fwd)</span>
                        <button
                          type="button"
                          onClick={() => setReplyAnchor(null)}
                          className="hover:text-white cursor-pointer shrink-0"
                          aria-label="Clear reply anchor"
                        >
                          <X className="w-3 h-3" />
                        </button>
                      </span>
                    )}
                  </div>
                )}

                <form
                  onSubmit={(e) => void handleSend(e)}
                  className="p-3 flex items-end gap-2"
                >
                  <button
                    type="button"
                    onClick={() => {
                      setMentionPickerOpen((prev) => !prev);
                      setMentionTrigger(null);
                      textareaRef.current?.focus();
                    }}
                    title="Pick an @model to ask in this chat"
                    data-testid="remote-messaging-model-picker-btn"
                    className={`p-2 rounded-sm border transition cursor-pointer shrink-0 ${
                      mentionPickerOpen || selectedModel
                        ? 'border-indigo-400 bg-indigo-500/20 text-indigo-200'
                        : 'border-[var(--atax-theme-node-border)] bg-[var(--atax-theme-canvas)] text-[var(--atax-theme-text)] hover:border-indigo-400 hover:text-indigo-300'
                    }`}
                  >
                    <AtSign className="w-4 h-4" />
                  </button>
                  <textarea
                    ref={textareaRef}
                    rows={1}
                    value={draft}
                    onChange={handleDraftChange}
                    onKeyDown={handleKeyDown}
                    placeholder={`Message ${selectedWorker.hostname || getWorkerId(selectedWorker)} or type @ to ask an AI model…`}
                    disabled={sending}
                    data-testid="remote-messaging-composer"
                    className="flex-1 resize-none max-h-32 px-3.5 py-2 text-xs sm:text-sm bg-[var(--atax-theme-canvas)] border border-[var(--atax-theme-node-border)] rounded-sm text-[var(--atax-theme-node-text)] placeholder:text-[var(--atax-theme-text)]/45 focus:outline-none focus:border-[var(--atax-theme-accent)]"
                  />
                  <button
                    type="submit"
                    disabled={sending || !draft.trim()}
                    data-testid="remote-messaging-send"
                    className="px-4 py-2 rounded-sm bg-[var(--atax-theme-accent)] text-[#140D0B] font-mono text-xs font-semibold uppercase tracking-wider inline-flex items-center gap-1.5 disabled:opacity-45 disabled:cursor-not-allowed cursor-pointer shrink-0"
                  >
                    {sending ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    ) : (
                      <Send className="w-3.5 h-3.5" />
                    )}
                    Send
                  </button>
                </form>
              </div>
            </>
          )}
        </section>
      </div>
    </div>
  );
}
