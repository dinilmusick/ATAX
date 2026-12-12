import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft,
  Bot,
  Loader2,
  MessageSquare,
  Monitor,
  RefreshCw,
  Search,
  Send,
  Server,
  Smartphone,
} from 'lucide-react';
import type { LocalComputeWorkerRecord } from '../types/substrate';
import { useSubstrateEvents } from '../hooks/useSubstrateEvents';

interface RemoteMessagingViewProps {
  refreshTick?: number;
  onLoadingChange?: (loading: boolean) => void;
}

interface RemoteWorkerMessageItem {
  id: string;
  workerId: string;
  senderType: 'mcp_agent' | 'device_user' | 'owner' | string;
  senderLabel?: string;
  body: string;
  createdAt?: string;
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
  if (p.includes('android')) {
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

  const messagesEndRef = useRef<HTMLDivElement | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const selectedWorkerIdRef = useRef<string | null>(null);
  selectedWorkerIdRef.current = selectedWorkerId;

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

        // Prefetch latest message previews for up to 12 workers in parallel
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
      // Refresh previews for other workers as well and mark unread if needed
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

  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [activeMessages.length, selectedWorkerId]);

  const handleSelectWorker = (workerId: string) => {
    setSelectedWorkerId(workerId);
    setMobileShowChat(true);
    setChatError(null);
    setTimeout(() => textareaRef.current?.focus(), 60);
  };

  const handleSend = async (e?: React.FormEvent) => {
    e?.preventDefault();
    const targetId = selectedWorkerId;
    const text = draft.trim();
    if (!targetId || !text || sending) return;

    setSending(true);
    setChatError(null);
    try {
      const res = await fetch('/api/substrate/remote-worker-messages', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          workerId: targetId,
          body: text,
          senderLabel: 'ATAX Dashboard',
        }),
      });
      const payload = await res.json().catch(() => ({}));
      if (!res.ok) {
        setChatError(payload?.error || `Failed to send message (HTTP ${res.status})`);
        return;
      }
      setDraft('');
      if (payload?.message) {
        setMessagesByWorker((prev) => {
          const existing = prev[targetId] || [];
          if (existing.some((m) => m.id === payload.message.id)) return prev;
          return { ...prev, [targetId]: [...existing, payload.message] };
        });
      } else {
        await fetchMessagesForWorker(targetId, { silent: true });
      }
    } catch (err) {
      setChatError(err instanceof Error ? err.message : 'Unable to send message');
    } finally {
      setSending(false);
    }
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      void handleSend();
    }
  };

  const onlineCount = useMemo(() => workers.filter((w) => w.online).length, [workers]);

  return (
    <div
      data-testid="remote-messaging-view"
      className="flex-1 flex flex-col min-h-[540px] h-[calc(100vh-7.25rem)] border border-[var(--atax-theme-node-border)] bg-[var(--atax-theme-canvas-panel)] rounded-sm overflow-hidden shadow-lg"
    >
      <div className="flex-1 flex min-h-0 overflow-hidden">
        {/* Left Sidebar: Worker Conversations List */}
        <aside
          className={`${
            mobileShowChat ? 'hidden md:flex' : 'flex'
          } w-full md:w-80 lg:w-96 shrink-0 flex-col border-r border-[var(--atax-theme-node-border)] bg-[var(--atax-theme-canvas-panel)]`}
        >
          {/* Sidebar Header */}
          <div className="px-4 py-3.5 border-b border-[var(--atax-theme-node-border)] flex items-center justify-between gap-2">
            <div className="flex items-center gap-2.5 min-w-0">
              <MessageSquare className="w-4 h-4 text-[var(--atax-theme-accent)] shrink-0" />
              <div className="min-w-0">
                <h1 className="font-display text-sm font-bold tracking-wider uppercase text-[var(--atax-theme-node-text)] truncate">
                  Worker Messages
                </h1>
                <p className="text-[11px] font-mono text-[var(--atax-theme-text)]/70">
                  {onlineCount} online · {workers.length} total
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={() => void loadWorkers()}
              title="Refresh workers & chats"
              className="p-1.5 rounded-xs border border-[var(--atax-theme-node-border)] text-[var(--atax-theme-text)] hover:text-[var(--atax-theme-accent)] hover:border-[var(--atax-theme-accent)] transition-colors cursor-pointer"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${workersLoading ? 'animate-spin' : ''}`} />
            </button>
          </div>

          {/* Search Input */}
          <div className="p-3 border-b border-[var(--atax-theme-node-border)]/70">
            <div className="relative">
              <Search className="w-3.5 h-3.5 absolute left-3 top-1/2 -translate-y-1/2 text-[var(--atax-theme-text)]/50 pointer-events-none" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search workers…"
                className="w-full pl-8 pr-3 py-1.5 text-xs bg-[var(--atax-theme-canvas)] border border-[var(--atax-theme-node-border)] rounded-xs text-[var(--atax-theme-node-text)] placeholder:text-[var(--atax-theme-text)]/45 focus:outline-none focus:border-[var(--atax-theme-accent)]"
              />
            </div>
          </div>

          {/* Workers List */}
          <div className="flex-1 overflow-y-auto divide-y divide-[var(--atax-theme-node-border)]/40">
            {workersError && (
              <div className="p-4 text-xs text-rose-400 font-mono">{workersError}</div>
            )}
            {!workersLoading && sortedFilteredWorkers.length === 0 && !workersError && (
              <div className="p-6 text-center text-xs text-[var(--atax-theme-text)]/65">
                {workers.length === 0
                  ? 'No ATAX Remote workers registered yet.'
                  : 'No workers match your search.'}
              </div>
            )}
            {sortedFilteredWorkers.map((worker) => {
              const id = getWorkerId(worker);
              const isSelected = id === selectedWorkerId;
              const msgs = messagesByWorker[id] || [];
              const lastMsg = msgs.length > 0 ? msgs[msgs.length - 1] : null;
              const hasUnread = Boolean(unreadWorkerIds[id]);
              const displayName = worker.hostname || id;

              let preview = `${worker.platform || 'remote'} · ${worker.arch || 'unknown'}`;
              if (lastMsg) {
                const prefix =
                  lastMsg.senderType === 'owner'
                    ? 'You: '
                    : lastMsg.senderType === 'mcp_agent'
                    ? `${lastMsg.senderLabel || 'Agent'}: `
                    : '';
                preview = `${prefix}${lastMsg.body}`;
              }

              return (
                <button
                  key={id}
                  type="button"
                  data-testid={`worker-chat-item-${id}`}
                  onClick={() => handleSelectWorker(id)}
                  className={`w-full text-left px-3.5 py-3 flex items-center gap-3 transition-colors cursor-pointer ${
                    isSelected
                      ? 'bg-[var(--atax-theme-accent)]/12 border-l-2 border-l-[var(--atax-theme-accent)]'
                      : 'hover:bg-[var(--atax-theme-canvas)]/70 border-l-2 border-l-transparent'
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
                Choose any connected Mac, Linux, or Android ATAX Remote worker on the left to read its 30-day message history and send messages directly.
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
                      {getWorkerId(selectedWorker)} · {selectedWorker.platform || 'remote'} {selectedWorker.arch || ''}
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
                  <div className="p-3 text-xs font-mono text-rose-300 bg-rose-500/10 border border-rose-500/30 rounded-xs">
                    {chatError}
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
                      Send a message below to start the conversation.
                    </p>
                  </div>
                ) : (
                  activeMessages.map((msg, idx) => {
                    const isOutgoing = msg.senderType === 'owner' || msg.senderType === 'mcp_agent';
                    const isMcpAgent = msg.senderType === 'mcp_agent';
                    const prevMsg = idx > 0 ? activeMessages[idx - 1] : null;
                    const currDay = formatDateDivider(msg.createdAt);
                    const prevDay = prevMsg ? formatDateDivider(prevMsg.createdAt) : null;
                    const showDateDivider = currDay !== prevDay;

                    const senderTitle =
                      msg.senderType === 'owner'
                        ? msg.senderLabel || 'You'
                        : msg.senderType === 'mcp_agent'
                        ? msg.senderLabel || 'ATAX MCP Agent'
                        : msg.senderLabel || selectedWorker.hostname || 'Remote Worker';

                    return (
                      <React.Fragment key={msg.id}>
                        {showDateDivider && (
                          <div className="flex items-center justify-center my-2">
                            <span className="px-2.5 py-0.5 text-[10px] font-mono uppercase tracking-wider rounded-full bg-[var(--atax-theme-canvas-panel)] border border-[var(--atax-theme-node-border)] text-[var(--atax-theme-text)]/65">
                              {currDay}
                            </span>
                          </div>
                        )}
                        <div className={`flex ${isOutgoing ? 'justify-end' : 'justify-start'}`}>
                          <div
                            className={`max-w-[82%] sm:max-w-[70%] rounded-lg px-3.5 py-2.5 border shadow-xs ${
                              isOutgoing
                                ? 'bg-[var(--atax-theme-accent)]/15 border-[var(--atax-theme-accent)]/40 text-[var(--atax-theme-node-text)] rounded-br-xs'
                                : 'bg-[var(--atax-theme-canvas-panel)] border-[var(--atax-theme-node-border)] text-[var(--atax-theme-node-text)] rounded-bl-xs'
                            }`}
                          >
                            <div className="flex items-center justify-between gap-3 mb-1">
                              <span className="inline-flex items-center gap-1 text-[10px] font-mono uppercase tracking-wide text-[var(--atax-theme-text)]/70">
                                {isMcpAgent && <Bot className="w-3 h-3 text-[var(--atax-theme-accent)]" />}
                                {senderTitle}
                              </span>
                              <span className="text-[10px] font-mono text-[var(--atax-theme-text)]/50">
                                {formatShortTime(msg.createdAt)}
                              </span>
                            </div>
                            <p className="text-xs sm:text-[13px] leading-relaxed whitespace-pre-wrap break-words">
                              {msg.body}
                            </p>
                          </div>
                        </div>
                      </React.Fragment>
                    );
                  })
                )}
                <div ref={messagesEndRef} />
              </div>

              {/* Message Composer */}
              <form
                onSubmit={(e) => void handleSend(e)}
                className="p-3 border-t border-[var(--atax-theme-node-border)] bg-[var(--atax-theme-canvas-panel)] flex items-end gap-2.5 shrink-0"
              >
                <textarea
                  ref={textareaRef}
                  rows={1}
                  value={draft}
                  onChange={(e) => setDraft(e.target.value)}
                  onKeyDown={handleKeyDown}
                  placeholder={`Message ${selectedWorker.hostname || getWorkerId(selectedWorker)}… (Enter to send)`}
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
            </>
          )}
        </section>
      </div>
    </div>
  );
}
