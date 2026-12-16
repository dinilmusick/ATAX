import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft,
  AtSign,
  BarChart3,
  Bot,
  Brain,
  Check,
  CheckSquare,
  ClipboardList,
  CornerUpLeft,
  Eye,
  Globe,
  Hash,
  Loader2,
  MessageSquare,
  Monitor,
  Plus,
  RefreshCw,
  Search,
  Send,
  Server,
  Smartphone,
  Sparkles,
  Target,
  Trash2,
  Users,
  X,
} from 'lucide-react';
import type { LocalComputeWorkerRecord } from '../types/substrate';
import { useSubstrateEvents } from '../hooks/useSubstrateEvents';
import {
  AiModelBadge,
  RichChatMessage,
  looksLikeHtmlFragment,
  type ChatPoll,
  type ChatQuestionnaire,
  type ChatQuestionnaireQuestion,
  type MentionedEntityRef,
} from './RichChatMessage';
import { BrowserWorkspaceView } from './BrowserWorkspaceView';

interface RemoteMessagingViewProps {
  refreshTick?: number;
  onLoadingChange?: (loading: boolean) => void;
  initialBrowserSessionId?: string | null;
  initialBrowserAutoLive?: 'view' | 'interact' | null;
  initialBrowserProviderSessionId?: string | null;
  initialBrowserStartUrl?: string | null;
}

interface RemoteMessageMetadata {
  contentFormat?: 'plain_text' | 'markdown' | 'html' | string;
  polls?: ChatPoll[];
  questionnaires?: ChatQuestionnaire[];
  mentionedEntities?: MentionedEntityRef[];
  aiModel?: {
    handle?: string;
    modelId?: string;
    providerId?: string;
    displayName?: string;
    alias?: string | null;
  };
  replyToMessageId?: string;
  anchorMessageId?: string;
  groupId?: string;
  groupName?: string;
  contextWindow?: {
    priorCount?: number;
    forwardCount?: number;
  };
}

interface RemoteWorkerMessageItem {
  id: string;
  workerId: string;
  channelId?: string;
  isGroup?: boolean;
  senderType: 'mcp_agent' | 'device_user' | 'owner' | string;
  senderLabel?: string;
  body: string;
  contentFormat?: 'plain_text' | 'markdown' | 'html' | string;
  deliveryStatus?: 'queued' | 'dispatched' | 'received' | 'displayed' | 'read' | string;
  deliveredAt?: string | null;
  ackAt?: string | null;
  metadata?: RemoteMessageMetadata;
  createdAt?: string;
}

interface ChatGroupRecord {
  groupId: string;
  name: string;
  description?: string;
  topic?: string;
  memberWorkerIds: string[];
  createdBy?: string;
  createdAt?: string;
  updatedAt?: string;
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

interface ChatMentionEntity extends MentionedEntityRef {
  mentionToken: string;
  subtitle?: string;
  scopeKey?: string | null;
}

type MentionCategoryTab = 'all' | 'model' | 'brain' | 'vision' | 'goal' | 'task';

type UnifiedMentionSuggestion =
  | { type: 'model'; key: string; model: ChatMentionModel }
  | { type: 'entity'; key: string; entity: ChatMentionEntity };

function getWorkerId(worker: LocalComputeWorkerRecord): string {
  return String(worker.worker_id || worker.hostname || '').trim();
}

function isGroupChannel(id: string | null): boolean {
  return Boolean(id && id.startsWith('grp_'));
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

function resolveWorkerUiState(worker: LocalComputeWorkerRecord & {
  connectionState?: string;
  connection_state?: string;
  executionState?: string;
  execution_state?: string;
}): { label: string; badgeClass: string; dotClass: string } {
  const conn = String(worker.connectionState || worker.connection_state || (worker.online ? 'connected' : 'offline')).toLowerCase();
  const exec = String(worker.executionState || worker.execution_state || worker.status || '').toLowerCase();
  const rawStatus = String(worker.status || '').toLowerCase();
  if (rawStatus === 'cancelling') {
    return {
      label: 'cancelling',
      badgeClass: 'border-amber-500/40 bg-amber-500/10 text-amber-300',
      dotClass: 'bg-amber-400',
    };
  }
  if (conn === 'stale') {
    return {
      label: 'stale',
      badgeClass: 'border-amber-500/40 bg-amber-500/10 text-amber-300',
      dotClass: 'bg-amber-400',
    };
  }
  if (conn === 'offline' || exec === 'disabled') {
    return {
      label: exec === 'disabled' ? 'disabled' : 'offline',
      badgeClass: 'border-zinc-500/40 bg-zinc-500/10 text-zinc-400',
      dotClass: 'bg-zinc-500',
    };
  }
  if (exec === 'busy' || rawStatus === 'busy') {
    return {
      label: 'busy',
      badgeClass: 'border-sky-500/40 bg-sky-500/10 text-sky-300',
      dotClass: 'bg-sky-400',
    };
  }
  if (exec === 'suspended') {
    return {
      label: 'connected · suspended',
      badgeClass: 'border-amber-500/40 bg-amber-500/10 text-amber-300',
      dotClass: 'bg-emerald-400',
    };
  }
  if (exec === 'draining') {
    return {
      label: 'draining',
      badgeClass: 'border-amber-500/40 bg-amber-500/10 text-amber-300',
      dotClass: 'bg-amber-400',
    };
  }
  return {
    label: 'connected',
    badgeClass: 'border-emerald-500/40 bg-emerald-500/10 text-emerald-300',
    dotClass: 'bg-emerald-400',
  };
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

function EntityKindIcon({ kind, className }: { kind: string; className?: string }) {
  switch (kind.toLowerCase()) {
    case 'brain':
      return <Brain className={className} />;
    case 'vision':
      return <Eye className={className} />;
    case 'goal':
      return <Target className={className} />;
    default:
      return <CheckSquare className={className} />;
  }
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

function detectActiveMentionQuery(
  text: string,
  caretPos: number
): { start: number; trigger: '@' | '#'; query: string } | null {
  const before = text.slice(0, caretPos);
  const match = /(?:^|\s)([@#])([A-Za-z0-9._:/-]*)$/.exec(before);
  if (!match) return null;
  const trigger = match[1] as '@' | '#';
  const query = match[2] || '';
  const start = before.length - query.length - 1;
  return { start, trigger, query };
}

export function RemoteMessagingView({
  refreshTick = 0,
  onLoadingChange,
  initialBrowserSessionId = null,
  initialBrowserAutoLive = null,
  initialBrowserProviderSessionId = null,
  initialBrowserStartUrl = null,
}: RemoteMessagingViewProps) {
  const [workers, setWorkers] = useState<LocalComputeWorkerRecord[]>([]);
  const [workersLoading, setWorkersLoading] = useState(true);
  const [workersError, setWorkersError] = useState<string | null>(null);

  // Slack-style Group Chats
  const [groups, setGroups] = useState<ChatGroupRecord[]>([]);
  const [groupsLoading, setGroupsLoading] = useState(false);

  const [searchQuery, setSearchQuery] = useState('');
  const [selectedChannelId, setSelectedChannelId] = useState<string | null>(null);
  const [mobileShowChat, setMobileShowChat] = useState(false);

  const [messagesByChannel, setMessagesByChannel] = useState<Record<string, RemoteWorkerMessageItem[]>>({});
  const [unreadChannelIds, setUnreadChannelIds] = useState<Record<string, boolean>>({});
  const [chatLoading, setChatLoading] = useState(false);
  const [chatError, setChatError] = useState<string | null>(null);

  const [draft, setDraft] = useState('');
  const [sending, setSending] = useState(false);
  const [thinkingModelLabel, setThinkingModelLabel] = useState<string | null>(null);

  // Unified @ / # mention state (Models + Brains + Visions + Goals + Tasks)
  const [availableModels, setAvailableModels] = useState<ChatMentionModel[]>([]);
  const [availableEntities, setAvailableEntities] = useState<ChatMentionEntity[]>([]);
  const [catalogLoading, setCatalogLoading] = useState(false);
  const [selectedModel, setSelectedModel] = useState<ChatMentionModel | null>(null);
  const [selectedEntities, setSelectedEntities] = useState<ChatMentionEntity[]>([]);
  const [mentionTrigger, setMentionTrigger] = useState<{ start: number; trigger: '@' | '#'; query: string } | null>(null);
  const [mentionPickerOpen, setMentionPickerOpen] = useState(false);
  const [mentionTab, setMentionTab] = useState<MentionCategoryTab>('all');
  const [mentionHighlightIdx, setMentionHighlightIdx] = useState(0);

  // Reply / historical context anchor (for 10-prior & 10-forward AI context)
  const [replyAnchor, setReplyAnchor] = useState<RemoteWorkerMessageItem | null>(null);
  const [votingPollKey, setVotingPollKey] = useState<string | null>(null);
  const [submittingQuestionnaireKey, setSubmittingQuestionnaireKey] = useState<string | null>(null);
  const [composerPreviewOpen, setComposerPreviewOpen] = useState(false);

  // Poll Builder modal
  const [pollBuilderOpen, setPollBuilderOpen] = useState(false);
  const [pollQuestion, setPollQuestion] = useState('');
  const [pollAllowMultiple, setPollAllowMultiple] = useState(false);
  const [pollOptions, setPollOptions] = useState<string[]>(['', '']);

  // Questionnaire Builder modal
  const [qnrBuilderOpen, setQnrBuilderOpen] = useState(false);
  const [qnrTitle, setQnrTitle] = useState('');
  const [qnrDescription, setQnrDescription] = useState('');
  const [qnrQuestions, setQnrQuestions] = useState<
    Array<{
      id: string;
      prompt: string;
      type: ChatQuestionnaireQuestion['type'];
      required: boolean;
      optionsText: string;
    }>
  >([
    { id: 'q_1', prompt: '', type: 'single_choice', required: true, optionsText: 'Option A, Option B' },
  ]);

  // Create / Manage Group modals
  const [createGroupOpen, setCreateGroupOpen] = useState(false);
  const [newGroupName, setNewGroupName] = useState('');
  const [newGroupTopic, setNewGroupTopic] = useState('');
  const [newGroupMembers, setNewGroupMembers] = useState<string[]>([]);
  const [groupSaving, setGroupSaving] = useState(false);

  const [manageGroupOpen, setManageGroupOpen] = useState(false);
  const [editGroupTopic, setEditGroupTopic] = useState('');
  const [editGroupMembers, setEditGroupMembers] = useState<string[]>([]);

  // Integrated Browser Session Pane associated with the active conversation/worker
  const [browserPaneOpen, setBrowserPaneOpen] = useState(Boolean(initialBrowserSessionId));
  const [browserSessionCounts, setBrowserSessionCounts] = useState<{
    total: number;
    scoped: number;
    intervention: number;
  }>({ total: 0, scoped: 0, intervention: 0 });

  const messagesEndRef = useRef<HTMLDivElement | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const selectedChannelIdRef = useRef<string | null>(null);
  selectedChannelIdRef.current = selectedChannelId;

  const loadMentionsCatalog = useCallback(async () => {
    setCatalogLoading(true);
    try {
      const res = await fetch('/api/substrate/remote-worker-messages/mentions?limit=180', {
        cache: 'no-store',
      });
      const payload = await res.json().catch(() => ({}));
      if (res.ok) {
        if (Array.isArray(payload?.models)) setAvailableModels(payload.models);
        if (Array.isArray(payload?.entities)) setAvailableEntities(payload.entities);
      }
    } catch {
      // Keep existing catalog on transient failure
    } finally {
      setCatalogLoading(false);
    }
  }, []);

  const fetchMessagesForChannel = useCallback(async (channelId: string, opts?: { silent?: boolean }) => {
    if (!channelId) return;
    if (!opts?.silent) {
      setChatLoading(true);
      setChatError(null);
    }
    try {
      const paramKey = isGroupChannel(channelId) ? 'groupId' : 'workerId';
      const res = await fetch(
        `/api/substrate/remote-worker-messages?${paramKey}=${encodeURIComponent(channelId)}&limit=100`,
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
      setMessagesByChannel((prev) => ({ ...prev, [channelId]: list }));
    } catch (err) {
      if (!opts?.silent) {
        setChatError(err instanceof Error ? err.message : 'Unable to load channel messages');
      }
    } finally {
      if (!opts?.silent) {
        setChatLoading(false);
      }
    }
  }, []);

  const loadGroups = useCallback(async () => {
    setGroupsLoading(true);
    try {
      const res = await fetch('/api/substrate/remote-chat-groups?limit=100', { cache: 'no-store' });
      const payload = await res.json().catch(() => ({}));
      if (res.ok && Array.isArray(payload?.groups)) {
        const list: ChatGroupRecord[] = payload.groups;
        setGroups(list);
        if (!selectedChannelIdRef.current && list.length > 0) {
          setSelectedChannelId(list[0].groupId);
        }
        const idsToPrefetch = list.map((g) => g.groupId).slice(0, 10);
        await Promise.allSettled(
          idsToPrefetch.map((id) => fetchMessagesForChannel(id, { silent: true }))
        );
      }
    } catch {
      // Keep existing groups on transient failure
    } finally {
      setGroupsLoading(false);
    }
  }, [fetchMessagesForChannel]);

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

        if (!selectedChannelIdRef.current && deduped.length > 0) {
          const firstOnline = deduped.find((w) => w.online) || deduped[0];
          const firstId = getWorkerId(firstOnline);
          if (firstId) setSelectedChannelId(firstId);
        }

        const idsToPrefetch = deduped.map(getWorkerId).filter(Boolean).slice(0, 12);
        await Promise.allSettled(
          idsToPrefetch.map((id) => fetchMessagesForChannel(id, { silent: true }))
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
  }, [fetchMessagesForChannel, onLoadingChange]);

  useEffect(() => {
    void loadMentionsCatalog();
    void loadGroups();
    void loadWorkers();
  }, [loadMentionsCatalog, loadGroups, loadWorkers, refreshTick]);

  useEffect(() => {
    if (!selectedChannelId) return;
    setUnreadChannelIds((prev) => {
      if (!prev[selectedChannelId]) return prev;
      const next = { ...prev };
      delete next[selectedChannelId];
      return next;
    });
    setReplyAnchor(null);
    setManageGroupOpen(false);
    void fetchMessagesForChannel(selectedChannelId);
  }, [selectedChannelId, fetchMessagesForChannel]);

  useSubstrateEvents({
    tables: ['atax_local_workers', 'atax_remote_messages', 'atax_remote_chat_groups'],
    onEvent: (event) => {
      const table = String((event as { table?: string })?.table || '');
      if (table === 'atax_local_workers') {
        void loadWorkers();
        return;
      }
      if (table === 'atax_remote_chat_groups') {
        void loadGroups();
        return;
      }
      const activeId = selectedChannelIdRef.current;
      if (activeId) {
        void fetchMessagesForChannel(activeId, { silent: true });
      }
      const rowChannelId = String(
        (event as { record?: { worker_id?: string }; payload?: { worker_id?: string } })?.record?.worker_id ||
          (event as { payload?: { worker_id?: string } })?.payload?.worker_id ||
          ''
      ).trim();
      if (rowChannelId && rowChannelId !== activeId) {
        setUnreadChannelIds((prev) => ({ ...prev, [rowChannelId]: true }));
        void fetchMessagesForChannel(rowChannelId, { silent: true });
      }
    },
  });

  const workerNameById = useMemo(() => {
    const map = new Map<string, string>();
    for (const w of workers) {
      const id = getWorkerId(w);
      if (id) map.set(id, w.hostname || id);
    }
    return map;
  }, [workers]);

  const filteredGroups = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return [...groups]
      .filter((g) => {
        if (!q) return true;
        const hay = `${g.name} ${g.topic || ''} ${g.description || ''} ${g.groupId}`.toLowerCase();
        return hay.includes(q);
      })
      .sort((a, b) => {
        const aMsgs = messagesByChannel[a.groupId] || [];
        const bMsgs = messagesByChannel[b.groupId] || [];
        const aLast = aMsgs.length > 0 ? Date.parse(aMsgs[aMsgs.length - 1]?.createdAt || '') || 0 : Date.parse(a.updatedAt || '') || 0;
        const bLast = bMsgs.length > 0 ? Date.parse(bMsgs[bMsgs.length - 1]?.createdAt || '') || 0 : Date.parse(b.updatedAt || '') || 0;
        return bLast - aLast;
      });
  }, [groups, searchQuery, messagesByChannel]);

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
        const aMsgs = messagesByChannel[aId] || [];
        const bMsgs = messagesByChannel[bId] || [];
        const aLast = aMsgs.length > 0 ? Date.parse(aMsgs[aMsgs.length - 1]?.createdAt || '') || 0 : 0;
        const bLast = bMsgs.length > 0 ? Date.parse(bMsgs[bMsgs.length - 1]?.createdAt || '') || 0 : 0;
        if (aLast !== bLast) return bLast - aLast;
        if (Boolean(a.online) !== Boolean(b.online)) return a.online ? -1 : 1;
        return (a.hostname || aId).localeCompare(b.hostname || bId);
      });
  }, [workers, searchQuery, messagesByChannel]);

  const selectedGroup = useMemo(
    () => (isGroupChannel(selectedChannelId) ? groups.find((g) => g.groupId === selectedChannelId) || null : null),
    [groups, selectedChannelId]
  );

  const selectedWorker = useMemo(
    () => (!isGroupChannel(selectedChannelId) ? workers.find((w) => getWorkerId(w) === selectedChannelId) || null : null),
    [workers, selectedChannelId]
  );

  const activeMessages = useMemo(
    () => (selectedChannelId ? messagesByChannel[selectedChannelId] || [] : []),
    [messagesByChannel, selectedChannelId]
  );

  const filteredSuggestions = useMemo<UnifiedMentionSuggestion[]>(() => {
    const q = (mentionTrigger?.query || '').trim().toLowerCase();
    const out: UnifiedMentionSuggestion[] = [];

    if (mentionTab === 'all' || mentionTab === 'model') {
      for (const m of availableModels) {
        if (q) {
          const hay = `${m.handle} ${m.displayName} ${m.modelId} ${m.providerId} ${m.providerLabel}`.toLowerCase();
          if (!hay.includes(q)) continue;
        }
        out.push({ type: 'model', key: `model:${m.providerId}:${m.modelId}`, model: m });
        if (out.length >= (mentionTab === 'all' ? 8 : 20)) break;
      }
    }

    if (mentionTab !== 'model') {
      for (const ent of availableEntities) {
        if (mentionTab !== 'all' && ent.kind !== mentionTab) continue;
        if (q) {
          const hay = `${ent.handle} ${ent.title} ${ent.kind} ${ent.nodeKey || ''} ${ent.description || ''} ${(ent.tags || []).join(' ')}`.toLowerCase();
          if (!hay.includes(q)) continue;
        }
        out.push({ type: 'entity', key: `entity:${ent.kind}:${ent.id}`, entity: ent });
        if (out.length >= 24) break;
      }
    }

    return out;
  }, [availableModels, availableEntities, mentionTrigger, mentionTab]);

  useEffect(() => {
    setMentionHighlightIdx(0);
  }, [mentionTrigger?.query, mentionTab, mentionPickerOpen]);

  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [activeMessages.length, selectedChannelId, thinkingModelLabel]);

  const handleSelectChannel = (channelId: string) => {
    setSelectedChannelId(channelId);
    setMobileShowChat(true);
    setChatError(null);
    setTimeout(() => textareaRef.current?.focus(), 60);
  };

  const applySuggestion = (item: UnifiedMentionSuggestion) => {
    const insertedToken =
      item.type === 'model' ? `@${item.model.handle} ` : `${item.entity.mentionToken} `;

    if (item.type === 'model') {
      setSelectedModel(item.model);
    } else {
      setSelectedEntities((prev) =>
        prev.some((e) => e.kind === item.entity.kind && e.id === item.entity.id)
          ? prev
          : [...prev, item.entity]
      );
    }

    if (mentionTrigger && textareaRef.current) {
      const caret = textareaRef.current.selectionStart ?? draft.length;
      const before = draft.slice(0, mentionTrigger.start);
      const after = draft.slice(caret);
      const next = `${before}${insertedToken}${after}`;
      setDraft(next);
      setTimeout(() => {
        if (textareaRef.current) {
          const nextPos = before.length + insertedToken.length;
          textareaRef.current.focus();
          textareaRef.current.setSelectionRange(nextPos, nextPos);
        }
      }, 20);
    } else {
      setDraft((prev) => (prev.includes(insertedToken.trim()) ? prev : `${prev ? `${prev.trimEnd()} ` : ''}${insertedToken}`));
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
    if (detected) {
      if (detected.trigger === '#' && mentionTab === 'model') {
        setMentionTab('all');
      }
      setMentionPickerOpen(true);
    } else {
      setMentionPickerOpen(false);
    }
  };

  const handleCreateGroup = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleanName = newGroupName.trim();
    if (!cleanName || groupSaving) return;
    setGroupSaving(true);
    setChatError(null);
    try {
      const res = await fetch('/api/substrate/remote-chat-groups', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: cleanName,
          topic: newGroupTopic.trim(),
          memberWorkerIds: newGroupMembers,
        }),
      });
      const payload = await res.json().catch(() => ({}));
      if (!res.ok) {
        setChatError(payload?.error || `Failed to create group (HTTP ${res.status})`);
        return;
      }
      const created: ChatGroupRecord | undefined = payload?.group;
      if (created?.groupId) {
        setGroups((prev) => [created, ...prev.filter((g) => g.groupId !== created.groupId)]);
        setSelectedChannelId(created.groupId);
        setMobileShowChat(true);
      } else {
        await loadGroups();
      }
      setCreateGroupOpen(false);
      setNewGroupName('');
      setNewGroupTopic('');
      setNewGroupMembers([]);
    } catch (err) {
      setChatError(err instanceof Error ? err.message : 'Unable to create group chat');
    } finally {
      setGroupSaving(false);
    }
  };

  const handleUpdateGroup = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedGroup || groupSaving) return;
    setGroupSaving(true);
    setChatError(null);
    try {
      const res = await fetch(`/api/substrate/remote-chat-groups/${encodeURIComponent(selectedGroup.groupId)}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          topic: editGroupTopic.trim(),
          memberWorkerIds: editGroupMembers,
        }),
      });
      const payload = await res.json().catch(() => ({}));
      if (!res.ok) {
        setChatError(payload?.error || `Failed to update group (HTTP ${res.status})`);
        return;
      }
      if (payload?.group) {
        setGroups((prev) => prev.map((g) => (g.groupId === payload.group.groupId ? payload.group : g)));
      }
      setManageGroupOpen(false);
    } catch (err) {
      setChatError(err instanceof Error ? err.message : 'Unable to update group');
    } finally {
      setGroupSaving(false);
    }
  };

  const handleDeleteGroup = async () => {
    if (!selectedGroup || groupSaving) return;
    setGroupSaving(true);
    setChatError(null);
    try {
      const res = await fetch(`/api/substrate/remote-chat-groups/${encodeURIComponent(selectedGroup.groupId)}`, {
        method: 'DELETE',
      });
      if (!res.ok) {
        const payload = await res.json().catch(() => ({}));
        setChatError(payload?.error || `Failed to delete group (HTTP ${res.status})`);
        return;
      }
      setGroups((prev) => prev.filter((g) => g.groupId !== selectedGroup.groupId));
      setManageGroupOpen(false);
      setSelectedChannelId(workers[0] ? getWorkerId(workers[0]) : null);
    } catch (err) {
      setChatError(err instanceof Error ? err.message : 'Unable to delete group');
    } finally {
      setGroupSaving(false);
    }
  };

  const handleVotePoll = async (messageId: string, pollId: string, optionId: string) => {
    if (!selectedChannelId) return;
    const key = `${messageId}:${pollId}:${optionId}`;
    setVotingPollKey(key);
    try {
      const res = await fetch('/api/substrate/remote-worker-messages/poll-vote', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          workerId: selectedChannelId,
          ...(isGroupChannel(selectedChannelId) ? { groupId: selectedChannelId } : {}),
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
        setMessagesByChannel((prev) => {
          const existing = prev[selectedChannelId] || [];
          return {
            ...prev,
            [selectedChannelId]: existing.map((m) => (m.id === payload.message.id ? payload.message : m)),
          };
        });
      }
    } catch (err) {
      setChatError(err instanceof Error ? err.message : 'Unable to record poll vote');
    } finally {
      setVotingPollKey(null);
    }
  };

  const handleSubmitQuestionnaire = async (
    messageId: string,
    questionnaireId: string,
    answers: Record<string, string | string[] | number | boolean>
  ) => {
    if (!selectedChannelId) return;
    const key = `${messageId}:${questionnaireId}`;
    setSubmittingQuestionnaireKey(key);
    try {
      const res = await fetch('/api/substrate/remote-worker-messages/questionnaire-submit', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          workerId: selectedChannelId,
          ...(isGroupChannel(selectedChannelId) ? { groupId: selectedChannelId } : {}),
          messageId,
          questionnaireId,
          answers,
          respondentId: 'owner:dashboard',
          respondentLabel: 'ATAX Dashboard',
        }),
      });
      const payload = await res.json().catch(() => ({}));
      if (!res.ok) {
        setChatError(payload?.error || `Failed to submit questionnaire (HTTP ${res.status})`);
        return;
      }
      if (payload?.message) {
        setMessagesByChannel((prev) => {
          const existing = prev[selectedChannelId] || [];
          return {
            ...prev,
            [selectedChannelId]: existing.map((m) => (m.id === payload.message.id ? payload.message : m)),
          };
        });
      }
    } catch (err) {
      setChatError(err instanceof Error ? err.message : 'Unable to submit questionnaire response');
    } finally {
      setSubmittingQuestionnaireKey(null);
    }
  };

  const handleSendPoll = async (e: React.FormEvent) => {
    e.preventDefault();
    const targetId = selectedChannelId;
    const question = pollQuestion.trim();
    const cleanOptions = pollOptions.map((o) => o.trim()).filter(Boolean);
    if (!targetId || !question || cleanOptions.length < 2 || sending) return;

    setSending(true);
    setChatError(null);
    try {
      const res = await fetch('/api/substrate/remote-worker-messages', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          workerId: targetId,
          ...(isGroupChannel(targetId) ? { groupId: targetId } : {}),
          body: draft.trim() || `**Poll:** ${question}`,
          senderLabel: 'ATAX Dashboard',
          contentFormat: 'markdown',
          polls: [{ question, allowMultiple: pollAllowMultiple, options: cleanOptions }],
        }),
      });
      const payload = await res.json().catch(() => ({}));
      if (!res.ok) {
        setChatError(payload?.error || `Failed to create poll (HTTP ${res.status})`);
        return;
      }
      setPollBuilderOpen(false);
      setPollQuestion('');
      setPollAllowMultiple(false);
      setPollOptions(['', '']);
      if (draft.trim()) setDraft('');
      if (payload?.message) {
        setMessagesByChannel((prev) => {
          const next = [...(prev[targetId] || [])];
          if (!next.some((m) => m.id === payload.message.id)) next.push(payload.message);
          return { ...prev, [targetId]: next };
        });
      }
    } catch (err) {
      setChatError(err instanceof Error ? err.message : 'Unable to create poll');
    } finally {
      setSending(false);
    }
  };

  const handleSendQuestionnaire = async (e: React.FormEvent) => {
    e.preventDefault();
    const targetId = selectedChannelId;
    const title = qnrTitle.trim();
    const builtQuestions = qnrQuestions
      .map((q, idx) => {
        const prompt = q.prompt.trim();
        if (!prompt) return null;
        const needsOptions = q.type === 'single_choice' || q.type === 'multi_choice';
        const options = needsOptions
          ? q.optionsText
              .split(',')
              .map((s) => s.trim())
              .filter(Boolean)
          : undefined;
        if (needsOptions && (!options || options.length < 2)) return null;
        return {
          id: q.id || `q_${idx + 1}`,
          prompt,
          type: q.type,
          required: q.required,
          ...(options ? { options } : {}),
          ...(q.type === 'rating' ? { scaleMin: 1, scaleMax: 5 } : {}),
        };
      })
      .filter(Boolean);

    if (!targetId || !title || builtQuestions.length === 0 || sending) return;

    setSending(true);
    setChatError(null);
    try {
      const res = await fetch('/api/substrate/remote-worker-messages', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          workerId: targetId,
          ...(isGroupChannel(targetId) ? { groupId: targetId } : {}),
          body: draft.trim() || `**Planning Questionnaire:** ${title}`,
          senderLabel: 'ATAX Dashboard',
          contentFormat: 'markdown',
          questionnaires: [
            {
              title,
              description: qnrDescription.trim() || undefined,
              questions: builtQuestions,
            },
          ],
        }),
      });
      const payload = await res.json().catch(() => ({}));
      if (!res.ok) {
        setChatError(payload?.error || `Failed to create questionnaire (HTTP ${res.status})`);
        return;
      }
      setQnrBuilderOpen(false);
      setQnrTitle('');
      setQnrDescription('');
      setQnrQuestions([
        { id: 'q_1', prompt: '', type: 'single_choice', required: true, optionsText: 'Option A, Option B' },
      ]);
      if (draft.trim()) setDraft('');
      if (payload?.message) {
        setMessagesByChannel((prev) => {
          const next = [...(prev[targetId] || [])];
          if (!next.some((m) => m.id === payload.message.id)) next.push(payload.message);
          return { ...prev, [targetId]: next };
        });
      }
    } catch (err) {
      setChatError(err instanceof Error ? err.message : 'Unable to create questionnaire');
    } finally {
      setSending(false);
    }
  };

  const handleSelectEntityFromMessage = (ent: MentionedEntityRef) => {
    const tokenPrefix = String(ent.kind).toLowerCase() === 'brain' ? '@' : '#';
    const token = `${tokenPrefix}${ent.handle || `${ent.kind}:${ent.id}`}`;
    setSelectedEntities((prev) =>
      prev.some((e) => e.kind === ent.kind && e.id === ent.id)
        ? prev
        : [...prev, { ...ent, mentionToken: token }]
    );
    setDraft((prev) => (prev.includes(token) ? prev : `${prev ? `${prev.trimEnd()} ` : ''}${token} `));
    textareaRef.current?.focus();
  };

  const handleSend = async (e?: React.FormEvent) => {
    e?.preventDefault();
    const targetId = selectedChannelId;
    const text = draft.trim();
    if (!targetId || !text || sending) return;

    const inlineModelMention = /(?:^|\s)@(?!brain:|vision:|goal:|task:)([A-Za-z0-9._:/-]{2,128})/i.exec(text);
    const activeModel =
      selectedModel ||
      (inlineModelMention
        ? availableModels.find(
            (m) =>
              m.handle.toLowerCase() === inlineModelMention[1].toLowerCase() ||
              m.modelId.toLowerCase() === inlineModelMention[1].toLowerCase()
          ) || null
        : null);

    setSending(true);
    setChatError(null);
    setMentionPickerOpen(false);
    setMentionTrigger(null);
    if (activeModel || inlineModelMention) {
      setThinkingModelLabel(activeModel ? `@${activeModel.handle}` : `@${inlineModelMention?.[1]}`);
    }

    try {
      const res = await fetch('/api/substrate/remote-worker-messages', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          workerId: targetId,
          ...(isGroupChannel(targetId) ? { groupId: targetId } : {}),
          body: text,
          senderLabel: 'ATAX Dashboard',
          contentFormat: looksLikeHtmlFragment(text) ? 'html' : 'markdown',
          ...(selectedModel
            ? {
                mentionModelId: selectedModel.modelId,
                mentionProviderId: selectedModel.providerId,
              }
            : {}),
          ...(selectedEntities.length > 0
            ? {
                mentionedEntities: selectedEntities.map((ent) => ({
                  id: ent.id,
                  kind: ent.kind,
                  handle: ent.handle,
                  title: ent.title,
                  status: ent.status,
                  nodeKey: ent.nodeKey,
                  description: ent.description,
                })),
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
      setComposerPreviewOpen(false);
      setSelectedModel(null);
      setSelectedEntities([]);
      setReplyAnchor(null);

      if (payload?.aiError) {
        setChatError(String(payload.aiError));
      }

      if (payload?.message || payload?.aiReply) {
        setMessagesByChannel((prev) => {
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
        await fetchMessagesForChannel(targetId, { silent: true });
      }
    } catch (err) {
      setChatError(err instanceof Error ? err.message : 'Unable to send message');
    } finally {
      setSending(false);
      setThinkingModelLabel(null);
    }
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (mentionPickerOpen && filteredSuggestions.length > 0) {
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        setMentionHighlightIdx((prev) => (prev + 1) % filteredSuggestions.length);
        return;
      }
      if (e.key === 'ArrowUp') {
        e.preventDefault();
        setMentionHighlightIdx((prev) => (prev - 1 + filteredSuggestions.length) % filteredSuggestions.length);
        return;
      }
      if (e.key === 'Enter' || e.key === 'Tab') {
        e.preventDefault();
        const chosen = filteredSuggestions[mentionHighlightIdx] || filteredSuggestions[0];
        if (chosen) applySuggestion(chosen);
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
  const entityCounts = useMemo(
    () => ({
      brain: availableEntities.filter((e) => e.kind === 'brain').length,
      vision: availableEntities.filter((e) => e.kind === 'vision').length,
      goal: availableEntities.filter((e) => e.kind === 'goal').length,
      storage_volume: availableEntities.filter((e) => e.kind === 'storage_volume').length,
      capability_workflow: availableEntities.filter((e) => e.kind === 'capability_workflow').length,
    }),
    [availableEntities]
  );

  const activeHeaderTitle = selectedGroup
    ? `# ${selectedGroup.name}`
    : selectedWorker
      ? selectedWorker.hostname || getWorkerId(selectedWorker)
      : '';

  return (
    <div data-testid="remote-messaging-root" className="h-full min-h-0 w-full flex flex-col bg-[var(--atax-theme-canvas)] text-[var(--atax-theme-text)] overflow-hidden">
      <div className="flex-1 min-h-0 flex overflow-hidden">
        {/* Left Slack-Style Sidebar: Group Channels + Direct Messages */}
        <aside
          className={`${
            mobileShowChat ? 'hidden md:flex' : 'flex'
          } w-full md:w-80 lg:w-96 shrink-0 min-h-0 overflow-hidden flex-col border-r border-[var(--atax-theme-node-border)] bg-[var(--atax-theme-canvas-panel)]`}
        >
          {/* Sidebar Header */}
          <div className="p-3.5 shrink-0 border-b border-[var(--atax-theme-node-border)] space-y-2.5">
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
                    void loadGroups();
                    void loadMentionsCatalog();
                  }}
                  title="Refresh channels, remotes & mentions catalog"
                  className="p-1.5 rounded-xs border border-[var(--atax-theme-node-border)] text-[var(--atax-theme-text)] hover:text-[var(--atax-theme-accent)] hover:border-[var(--atax-theme-accent)] transition-colors cursor-pointer"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${workersLoading || groupsLoading ? 'animate-spin' : ''}`} />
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
                placeholder="Search channels or remotes…"
                className="w-full pl-8 pr-3 py-1.5 text-xs bg-[var(--atax-theme-canvas)] border border-[var(--atax-theme-node-border)] rounded-xs text-[var(--atax-theme-node-text)] placeholder:text-[var(--atax-theme-text)]/45 focus:outline-none focus:border-[var(--atax-theme-accent)]"
              />
            </div>

            {/* Readiness Strip */}
            <div className="flex items-center justify-between text-[10px] font-mono text-[var(--atax-theme-text)]/65">
              <span className="inline-flex items-center gap-1 truncate">
                <Sparkles className="w-3 h-3 text-indigo-400 shrink-0" />
                <span>
                  <span className="text-indigo-300">@model</span> · <span className="text-violet-300">@brain</span> ·{' '}
                  <span className="text-amber-300">#vision</span>
                </span>
              </span>
              <span className="shrink-0">
                {catalogLoading ? '…' : `${availableModels.length} AI · ${availableEntities.length} ctx`}
              </span>
            </div>
          </div>

          {/* Channels + DMs List */}
          <div data-testid="remote-messaging-contact-list" className="flex-1 min-h-0 overflow-y-auto overscroll-contain">
            {/* Group Chats Section */}
            <div className="px-3.5 pt-3 pb-1.5 flex items-center justify-between">
              <span className="text-[10px] font-mono uppercase tracking-wider text-[var(--atax-theme-text)]/60 font-semibold flex items-center gap-1.5">
                <Users className="w-3 h-3" />
                Group Channels ({filteredGroups.length})
              </span>
              <button
                type="button"
                onClick={() => {
                  setNewGroupMembers(workers.map(getWorkerId).filter(Boolean));
                  setCreateGroupOpen(true);
                }}
                data-testid="remote-messaging-new-group-btn"
                className="inline-flex items-center gap-1 text-[10px] font-mono px-1.5 py-0.5 rounded border border-[var(--atax-theme-node-border)] text-[var(--atax-theme-accent)] hover:bg-[var(--atax-theme-accent)]/15 transition cursor-pointer"
              >
                <Plus className="w-3 h-3" />
                New Group
              </button>
            </div>

            {filteredGroups.length === 0 ? (
              <div className="px-3.5 pb-3 text-[11px] text-[var(--atax-theme-text)]/50">
                Create a group channel to add multiple ATAX Remotes, MCP agents, and AI models in one room.
              </div>
            ) : (
              <div className="divide-y divide-[var(--atax-theme-node-border)]/40 border-b border-[var(--atax-theme-node-border)]/60">
                {filteredGroups.map((group) => {
                  const isSelected = group.groupId === selectedChannelId;
                  const msgs = messagesByChannel[group.groupId] || [];
                  const lastMsg = msgs.length > 0 ? msgs[msgs.length - 1] : null;
                  const hasUnread = Boolean(unreadChannelIds[group.groupId]);
                  const preview = lastMsg
                    ? `${lastMsg.senderLabel || lastMsg.senderType}: ${lastMsg.body}`
                    : group.topic || `${group.memberWorkerIds.length} remote member${group.memberWorkerIds.length === 1 ? '' : 's'}`;

                  return (
                    <button
                      key={group.groupId}
                      type="button"
                      onClick={() => handleSelectChannel(group.groupId)}
                      data-testid={`remote-chat-group-${group.groupId}`}
                      className={`w-full text-left px-3.5 py-2.5 flex items-center gap-3 transition-colors cursor-pointer ${
                        isSelected
                          ? 'bg-[var(--atax-theme-accent)]/15 border-l-2 border-l-[var(--atax-theme-accent)]'
                          : 'hover:bg-[var(--atax-theme-canvas)]/60 border-l-2 border-l-transparent'
                      }`}
                    >
                      <div className="w-9 h-9 rounded-lg bg-indigo-500/15 border border-indigo-400/35 flex items-center justify-center text-indigo-300 shrink-0">
                        <Hash className="w-4 h-4" />
                      </div>
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-xs font-semibold text-[var(--atax-theme-node-text)] truncate">
                            {group.name}
                          </span>
                          <span className="text-[10px] font-mono text-[var(--atax-theme-text)]/55 shrink-0">
                            {formatSidebarTime(lastMsg?.createdAt || group.updatedAt)}
                          </span>
                        </div>
                        <div className="flex items-center justify-between gap-2 mt-0.5">
                          <p className="text-[11px] text-[var(--atax-theme-text)]/70 truncate">{preview}</p>
                          <div className="flex items-center gap-1.5 shrink-0">
                            <span className="text-[9.5px] font-mono px-1.5 py-0.2 rounded bg-[var(--atax-theme-canvas)] border border-[var(--atax-theme-node-border)] text-[var(--atax-theme-text)]/65">
                              {group.memberWorkerIds.length}
                            </span>
                            {hasUnread && <span className="w-2 h-2 rounded-full bg-[var(--atax-theme-accent)]" />}
                          </div>
                        </div>
                      </div>
                    </button>
                  );
                })}
              </div>
            )}

            {/* Direct Messages Section */}
            <div className="px-3.5 pt-3 pb-1.5 flex items-center justify-between">
              <span className="text-[10px] font-mono uppercase tracking-wider text-[var(--atax-theme-text)]/60 font-semibold">
                Direct Messages ({sortedFilteredWorkers.length})
              </span>
            </div>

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
                  Pair an Android, iOS, macOS, or Linux worker to chat directly or add it to a group channel.
                </p>
              </div>
            )}

            <div className="divide-y divide-[var(--atax-theme-node-border)]/40">
              {sortedFilteredWorkers.map((worker) => {
                const id = getWorkerId(worker);
                const isSelected = id === selectedChannelId;
                const msgs = messagesByChannel[id] || [];
                const lastMsg = msgs.length > 0 ? msgs[msgs.length - 1] : null;
                const hasUnread = Boolean(unreadChannelIds[id]);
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
                    onClick={() => handleSelectChannel(id)}
                    data-testid={`remote-chat-worker-${id}`}
                    className={`w-full text-left px-3.5 py-2.5 flex items-center gap-3 transition-colors cursor-pointer ${
                      isSelected
                        ? 'bg-[var(--atax-theme-accent)]/15 border-l-2 border-l-[var(--atax-theme-accent)]'
                        : 'hover:bg-[var(--atax-theme-canvas)]/60 border-l-2 border-l-transparent'
                    }`}
                  >
                    <div className="relative shrink-0">
                      <div className="w-9 h-9 rounded-full bg-[var(--atax-theme-canvas)] border border-[var(--atax-theme-node-border)] flex items-center justify-center text-[var(--atax-theme-node-text)]">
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
                        <p className="text-[11px] text-[var(--atax-theme-text)]/70 truncate">{preview}</p>
                        {hasUnread && <span className="w-2 h-2 rounded-full bg-[var(--atax-theme-accent)] shrink-0" />}
                      </div>
                    </div>
                  </button>
                );
              })}
            </div>
          </div>
        </aside>

        {/* Right Pane: Active Channel / Direct Thread */}
        <section
          className={`${
            mobileShowChat ? 'flex' : 'hidden md:flex'
          } flex-1 min-w-0 min-h-0 h-full overflow-hidden flex-col bg-[var(--atax-theme-canvas)] relative`}
        >
          {!selectedGroup && !selectedWorker ? (
            <div className="flex-1 flex flex-col items-center justify-center p-8 text-center">
              <div className="w-12 h-12 rounded-full border border-[var(--atax-theme-node-border)] bg-[var(--atax-theme-canvas-panel)] flex items-center justify-center mb-3 text-[var(--atax-theme-accent)]">
                <MessageSquare className="w-5 h-5" />
              </div>
              <h2 className="font-display text-sm font-bold uppercase tracking-wider text-[var(--atax-theme-node-text)]">
                Select a Channel or Remote
              </h2>
              <p className="text-xs text-[var(--atax-theme-text)]/65 mt-1 max-w-md">
                Create a Slack-style group channel with your ATAX Remotes or pick a direct thread. Type{' '}
                <span className="font-mono text-indigo-300">@</span> to summon AI models or Brains, and{' '}
                <span className="font-mono text-amber-300">#</span> to reference Visions, Goals, and Tasks.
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
                    aria-label="Back to channels list"
                  >
                    <ArrowLeft className="w-4 h-4" />
                  </button>

                  {selectedGroup ? (
                    <div className="w-9 h-9 rounded-lg bg-indigo-500/15 border border-indigo-400/35 flex items-center justify-center text-indigo-300 shrink-0">
                      <Hash className="w-4 h-4" />
                    </div>
                  ) : (
                    <div className="relative shrink-0">
                      <div className="w-9 h-9 rounded-full bg-[var(--atax-theme-canvas)] border border-[var(--atax-theme-node-border)] flex items-center justify-center text-[var(--atax-theme-node-text)]">
                        <WorkerPlatformIcon platform={selectedWorker?.platform} className="w-4 h-4" />
                      </div>
                      <span
                        className={`absolute bottom-0 right-0 w-2.5 h-2.5 rounded-full border-2 border-[var(--atax-theme-canvas-panel)] ${
                          selectedWorker?.online ? 'bg-emerald-400' : 'bg-zinc-500'
                        }`}
                      />
                    </div>
                  )}

                  <div className="min-w-0">
                    <div className="flex items-center gap-2 flex-wrap">
                      <h2 className="text-sm font-semibold text-[var(--atax-theme-node-text)] truncate">
                        {activeHeaderTitle}
                      </h2>
                      {selectedGroup ? (
                        <span className="text-[10px] font-mono px-1.5 py-0.5 rounded-xs border border-indigo-400/35 bg-indigo-500/10 text-indigo-300">
                          {selectedGroup.memberWorkerIds.length} remote{selectedGroup.memberWorkerIds.length === 1 ? '' : 's'}
                        </span>
                      ) : selectedWorker ? (() => {
                        const uiState = resolveWorkerUiState(selectedWorker as LocalComputeWorkerRecord & {
                          connectionState?: string;
                          connection_state?: string;
                          executionState?: string;
                          execution_state?: string;
                        });
                        return (
                          <span
                            data-testid="remote-worker-lifecycle-badge"
                            className={`text-[10px] font-mono uppercase px-1.5 py-0.5 rounded-xs border ${uiState.badgeClass}`}
                          >
                            {uiState.label}
                          </span>
                        );
                      })() : null}
                    </div>
                    <p className="text-[11px] font-mono text-[var(--atax-theme-text)]/60 truncate">
                      {selectedGroup
                        ? selectedGroup.topic ||
                          `Members: ${selectedGroup.memberWorkerIds.map((id) => workerNameById.get(id) || id).join(', ') || 'None'}`
                        : `${selectedWorker ? getWorkerId(selectedWorker) : ''} · @Models · @Brains · #Visions #Goals #Tasks`}
                    </p>
                  </div>
                </div>

                <div className="flex items-center gap-1.5 shrink-0">
                  {selectedGroup && (
                    <button
                      type="button"
                      onClick={() => {
                        setEditGroupTopic(selectedGroup.topic || '');
                        setEditGroupMembers([...selectedGroup.memberWorkerIds]);
                        setManageGroupOpen((prev) => !prev);
                      }}
                      className="px-2.5 py-1.5 rounded-xs border border-[var(--atax-theme-node-border)] text-xs font-mono text-[var(--atax-theme-text)] hover:border-indigo-400 hover:text-indigo-300 inline-flex items-center gap-1.5 transition cursor-pointer"
                    >
                      <Users className="w-3.5 h-3.5" />
                      Members
                    </button>
                  )}
                  <button
                    type="button"
                    data-testid="remote-messaging-browser-toggle"
                    onClick={() => setBrowserPaneOpen((prev) => !prev)}
                    title={browserPaneOpen ? 'Hide browser session pane' : 'Open browser session pane in this conversation'}
                    className={`px-2.5 py-1.5 rounded-xs border text-xs font-mono inline-flex items-center gap-1.5 transition cursor-pointer ${
                      browserPaneOpen
                        ? 'border-[var(--atax-theme-accent)] bg-[var(--atax-theme-accent)]/15 text-[var(--atax-theme-accent)]'
                        : 'border-[var(--atax-theme-node-border)] text-[var(--atax-theme-text)] hover:border-[var(--atax-theme-accent)] hover:text-[var(--atax-theme-accent)]'
                    }`}
                  >
                    <Globe className="w-3.5 h-3.5" />
                    <span>Browser</span>
                    {browserSessionCounts.intervention > 0 ? (
                      <span className="px-1 py-0.2 rounded-xs bg-amber-500/20 border border-amber-400/50 text-amber-300 text-[10px]">
                        {browserSessionCounts.intervention}
                      </span>
                    ) : browserSessionCounts.scoped > 0 ? (
                      <span className="px-1 py-0.2 rounded-xs bg-emerald-500/15 border border-emerald-400/40 text-emerald-300 text-[10px]">
                        {browserSessionCounts.scoped}
                      </span>
                    ) : null}
                  </button>
                  <button
                    type="button"
                    onClick={() => selectedChannelId && void fetchMessagesForChannel(selectedChannelId)}
                    title="Refresh conversation"
                    className="p-1.5 rounded-xs border border-[var(--atax-theme-node-border)] text-[var(--atax-theme-text)] hover:text-[var(--atax-theme-accent)] hover:border-[var(--atax-theme-accent)] transition-colors cursor-pointer"
                  >
                    <RefreshCw className={`w-3.5 h-3.5 ${chatLoading ? 'animate-spin' : ''}`} />
                  </button>
                </div>
              </div>

              {/* Manage Group Popover */}
              {manageGroupOpen && selectedGroup && (
                <form
                  onSubmit={(e) => void handleUpdateGroup(e)}
                  className="px-4 py-3 border-b border-indigo-400/30 bg-slate-950/90 space-y-3 shrink-0"
                >
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-semibold text-indigo-200">
                      Manage #{selectedGroup.name}
                    </span>
                    <button
                      type="button"
                      onClick={() => setManageGroupOpen(false)}
                      className="text-slate-400 hover:text-white cursor-pointer"
                    >
                      <X className="w-4 h-4" />
                    </button>
                  </div>
                  <input
                    type="text"
                    value={editGroupTopic}
                    onChange={(e) => setEditGroupTopic(e.target.value)}
                    placeholder="Channel topic (optional)…"
                    className="w-full px-3 py-1.5 text-xs bg-slate-900 border border-slate-700 rounded text-slate-100 focus:outline-none focus:border-indigo-400"
                  />
                  <div className="space-y-1.5">
                    <div className="text-[10px] font-mono uppercase text-slate-400">
                      ATAX Remote Members
                    </div>
                    <div className="flex flex-wrap gap-1.5">
                      {workers.map((w) => {
                        const id = getWorkerId(w);
                        const checked = editGroupMembers.includes(id);
                        return (
                          <button
                            key={id}
                            type="button"
                            onClick={() =>
                              setEditGroupMembers((prev) =>
                                prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]
                              )
                            }
                            className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs border transition cursor-pointer ${
                              checked
                                ? 'bg-indigo-500/20 border-indigo-400 text-indigo-100'
                                : 'bg-slate-900 border-slate-700 text-slate-300 hover:border-slate-500'
                            }`}
                          >
                            {checked && <Check className="w-3 h-3 text-indigo-300" />}
                            <span>{w.hostname || id}</span>
                          </button>
                        );
                      })}
                    </div>
                  </div>
                  <div className="flex items-center justify-between pt-1">
                    <button
                      type="button"
                      onClick={() => void handleDeleteGroup()}
                      disabled={groupSaving}
                      className="inline-flex items-center gap-1 text-xs text-rose-300 hover:text-rose-200 cursor-pointer"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                      Delete Channel
                    </button>
                    <button
                      type="submit"
                      disabled={groupSaving}
                      className="px-3 py-1.5 rounded bg-indigo-500 hover:bg-indigo-400 text-white text-xs font-semibold cursor-pointer disabled:opacity-50"
                    >
                      {groupSaving ? 'Saving…' : 'Save Changes'}
                    </button>
                  </div>
                </form>
              )}

              {/* Active Conversation Body + Optional Split Browser Session Pane */}
              <div className="flex-1 min-h-0 flex flex-col lg:flex-row overflow-hidden">
                <div className="flex-1 min-w-0 min-h-0 flex flex-col overflow-hidden">
              {/* Message Thread */}
              <div data-testid="remote-messaging-thread" className="flex-1 min-h-0 overflow-y-auto overscroll-contain px-4 sm:px-6 py-4 space-y-3">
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
                      No messages yet in {activeHeaderTitle}.
                    </p>
                    <p className="text-[11px] text-[var(--atax-theme-text)]/45 mt-1">
                      Start chatting, mention <span className="font-mono text-indigo-300">@model</span> to collaborate with an LLM, or reference{' '}
                      <span className="font-mono text-violet-300">@brain</span> /{' '}
                      <span className="font-mono text-amber-300">#vision</span> /{' '}
                      <span className="font-mono text-emerald-300">#goal</span> /{' '}
                      <span className="font-mono text-sky-300">#task</span>.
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
                        : msg.senderLabel || selectedWorker?.hostname || 'Remote Worker';

                    const contentFormat = msg.contentFormat || msg.metadata?.contentFormat || 'markdown';
                    const polls = Array.isArray(msg.metadata?.polls) ? msg.metadata?.polls : [];
                    const questionnaires = Array.isArray(msg.metadata?.questionnaires)
                      ? msg.metadata?.questionnaires
                      : [];
                    const mentionedEntities = Array.isArray(msg.metadata?.mentionedEntities)
                      ? msg.metadata?.mentionedEntities
                      : [];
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
                            className={`max-w-[88%] sm:max-w-[78%] rounded-xl px-3.5 py-2.5 border shadow-xs transition ${
                              isAnchorTarget ? 'ring-2 ring-indigo-400/70' : ''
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
                                  title="Anchor @model context on this message (-10/+10 messages)"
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
                              questionnaires={questionnaires}
                              mentionedEntities={mentionedEntities}
                              currentVoterId="owner:dashboard"
                              votingPollKey={votingPollKey}
                              submittingQuestionnaireKey={submittingQuestionnaireKey}
                              onVotePoll={(mId, pId, oId) => void handleVotePoll(mId, pId, oId)}
                              onSubmitQuestionnaire={(mId, qId, ans) => void handleSubmitQuestionnaire(mId, qId, ans)}
                              onSelectEntityMention={handleSelectEntityFromMessage}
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
                        <span className="font-mono font-semibold">{thinkingModelLabel}</span> is reading -10/+10 context &amp; referenced workspace entities…
                      </span>
                    </div>
                  </div>
                )}

                <div ref={messagesEndRef} />
              </div>

              {/* Message Composer + Unified @ / # Autosuggestions */}
              <div data-testid="remote-messaging-composer-dock" className="relative border-t border-[var(--atax-theme-node-border)] bg-[var(--atax-theme-canvas-panel)] shrink-0">
                {mentionPickerOpen && (
                  <div
                    data-testid="remote-messaging-model-suggestions"
                    className="absolute bottom-full left-3 right-3 sm:left-4 sm:right-auto sm:w-[32rem] mb-2 rounded-xl border border-indigo-400/40 bg-slate-950/95 backdrop-blur-md shadow-2xl overflow-hidden z-30"
                  >
                    <div className="px-3 py-2 border-b border-slate-800 space-y-2">
                      <div className="flex items-center justify-between text-[11px] text-slate-300">
                        <span className="inline-flex items-center gap-1.5 font-semibold">
                          <Sparkles className="w-3.5 h-3.5 text-indigo-400" />
                          Mention AI Models, Brains, Visions, Goals &amp; Tasks
                        </span>
                        <span className="text-[10px] font-mono text-slate-400">
                          ↑↓ · Enter · Esc
                        </span>
                      </div>
                      <div className="flex items-center gap-1 overflow-x-auto pb-0.5">
                        {(
                          [
                            ['all', 'All', availableModels.length + availableEntities.length],
                            ['model', 'Models', availableModels.length],
                            ['brain', 'Brains', entityCounts.brain],
                            ['vision', 'Visions', entityCounts.vision],
                            ['goal', 'Goals', entityCounts.goal],
                            ['capability_workflow', 'Workflows', entityCounts.capability_workflow],
                          ] as Array<[MentionCategoryTab, string, number]>
                        ).map(([tabId, label, count]) => (
                          <button
                            key={tabId}
                            type="button"
                            onMouseDown={(ev) => {
                              ev.preventDefault();
                              setMentionTab(tabId);
                            }}
                            className={`px-2 py-0.5 rounded-full text-[10px] font-mono transition cursor-pointer shrink-0 ${
                              mentionTab === tabId
                                ? 'bg-indigo-500/30 text-indigo-100 border border-indigo-400/50'
                                : 'bg-slate-900 text-slate-400 border border-slate-800 hover:text-slate-200'
                            }`}
                          >
                            {label} ({count})
                          </button>
                        ))}
                      </div>
                    </div>

                    <div className="max-h-64 overflow-y-auto divide-y divide-slate-800/70">
                      {filteredSuggestions.length === 0 ? (
                        <div className="px-3 py-4 text-xs text-slate-400 text-center">
                          No matching models or workspace entities found.
                        </div>
                      ) : (
                        filteredSuggestions.map((item, idx) => {
                          const isHighlighted = idx === mentionHighlightIdx;
                          if (item.type === 'model') {
                            const { model } = item;
                            return (
                              <button
                                key={item.key}
                                type="button"
                                onMouseDown={(ev) => {
                                  ev.preventDefault();
                                  applySuggestion(item);
                                }}
                                onMouseEnter={() => setMentionHighlightIdx(idx)}
                                className={`w-full text-left px-3 py-2 flex items-center justify-between gap-2 transition cursor-pointer ${
                                  isHighlighted ? 'bg-indigo-500/20 text-white' : 'text-slate-200 hover:bg-slate-900'
                                }`}
                              >
                                <div className="flex items-center gap-2 min-w-0">
                                  <Sparkles className="w-3.5 h-3.5 text-indigo-400 shrink-0" />
                                  <div className="min-w-0">
                                    <div className="text-xs font-semibold truncate">{model.displayName}</div>
                                    <div className="text-[10.5px] font-mono text-indigo-300 truncate">
                                      @{model.handle}
                                    </div>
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
                          }

                          const { entity } = item;
                          const kindColor =
                            entity.kind === 'brain'
                              ? 'text-violet-300 bg-violet-500/15 border-violet-400/30'
                              : entity.kind === 'vision'
                                ? 'text-amber-300 bg-amber-500/15 border-amber-400/30'
                                : entity.kind === 'goal'
                                  ? 'text-emerald-300 bg-emerald-500/15 border-emerald-400/30'
                                  : 'text-sky-300 bg-sky-500/15 border-sky-400/30';

                          return (
                            <button
                              key={item.key}
                              type="button"
                              onMouseDown={(ev) => {
                                ev.preventDefault();
                                applySuggestion(item);
                              }}
                              onMouseEnter={() => setMentionHighlightIdx(idx)}
                              className={`w-full text-left px-3 py-2 flex items-center justify-between gap-2 transition cursor-pointer ${
                                isHighlighted ? 'bg-indigo-500/20 text-white' : 'text-slate-200 hover:bg-slate-900'
                              }`}
                            >
                              <div className="flex items-center gap-2 min-w-0">
                                <EntityKindIcon kind={entity.kind} className="w-3.5 h-3.5 shrink-0 opacity-85" />
                                <div className="min-w-0">
                                  <div className="text-xs font-semibold truncate">{entity.title}</div>
                                  <div className="text-[10.5px] font-mono text-slate-400 truncate">
                                    {entity.mentionToken}
                                    {entity.subtitle ? ` · ${entity.subtitle}` : ''}
                                  </div>
                                </div>
                              </div>
                              <span className={`text-[9.5px] font-mono uppercase px-1.5 py-0.5 rounded border shrink-0 ${kindColor}`}>
                                {entity.kind}
                              </span>
                            </button>
                          );
                        })
                      )}
                    </div>
                  </div>
                )}

                {/* Active Chips: Selected Model, Attached Entities, Reply Anchor */}
                {(replyAnchor || selectedModel || selectedEntities.length > 0) && (
                  <div className="px-3 pt-2.5 flex flex-wrap items-center gap-1.5">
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
                    {selectedEntities.map((ent) => (
                      <span
                        key={`${ent.kind}:${ent.id}`}
                        className="inline-flex items-center gap-1.5 px-2 py-1 rounded-full text-[11px] bg-violet-500/15 text-violet-100 border border-violet-400/35"
                      >
                        <EntityKindIcon kind={ent.kind} className="w-3 h-3" />
                        <span className="truncate max-w-[160px]">{ent.title}</span>
                        <button
                          type="button"
                          onClick={() =>
                            setSelectedEntities((prev) =>
                              prev.filter((e) => !(e.kind === ent.kind && e.id === ent.id))
                            )
                          }
                          className="hover:text-white cursor-pointer"
                          aria-label={`Remove ${ent.title}`}
                        >
                          <X className="w-3 h-3" />
                        </button>
                      </span>
                    ))}
                    {replyAnchor && (
                      <span className="inline-flex items-center gap-1.5 px-2 py-1 rounded-full text-[11px] bg-cyan-500/15 text-cyan-200 border border-cyan-400/30 max-w-full">
                        <CornerUpLeft className="w-3 h-3 shrink-0" />
                        <span className="truncate max-w-[240px]">
                          Anchor: {replyAnchor.senderLabel || replyAnchor.senderType} — “{replyAnchor.body.slice(0, 44)}”
                        </span>
                        <span className="text-[10px] opacity-70 shrink-0">(-10/+10)</span>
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

                {/* Live Markdown / HTML Paste Preview */}
                {composerPreviewOpen && draft.trim() && (
                  <div className="mx-3 mt-2.5 rounded-lg border border-cyan-400/35 bg-slate-950/85 p-3">
                    <div className="flex items-center justify-between text-[10px] font-mono uppercase tracking-wider text-cyan-300 mb-1.5">
                      <span>
                        Live Preview ({looksLikeHtmlFragment(draft) ? 'HTML' : 'Markdown'})
                      </span>
                      <button
                        type="button"
                        onClick={() => setComposerPreviewOpen(false)}
                        className="text-slate-400 hover:text-white cursor-pointer"
                      >
                        Close
                      </button>
                    </div>
                    <RichChatMessage
                      messageId="draft-preview"
                      body={draft}
                      contentFormat={looksLikeHtmlFragment(draft) ? 'html' : 'markdown'}
                      currentVoterId="owner:dashboard"
                    />
                  </div>
                )}

                <form onSubmit={(e) => void handleSend(e)} className="p-3 flex items-end gap-1.5 sm:gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      setMentionTab('model');
                      setMentionPickerOpen((prev) => !prev || mentionTab !== 'model');
                      setMentionTrigger(null);
                      textareaRef.current?.focus();
                    }}
                    title="Mention a registered @model"
                    data-testid="remote-messaging-model-picker-btn"
                    className={`p-2 rounded-sm border transition cursor-pointer shrink-0 ${
                      (mentionPickerOpen && mentionTab === 'model') || selectedModel
                        ? 'border-indigo-400 bg-indigo-500/20 text-indigo-200'
                        : 'border-[var(--atax-theme-node-border)] bg-[var(--atax-theme-canvas)] text-[var(--atax-theme-text)] hover:border-indigo-400 hover:text-indigo-300'
                    }`}
                  >
                    <AtSign className="w-4 h-4" />
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setMentionTab('all');
                      setMentionPickerOpen((prev) => !prev || mentionTab === 'model');
                      setMentionTrigger(null);
                      textareaRef.current?.focus();
                    }}
                    title="Reference a Brain, Vision, Goal, or Task"
                    data-testid="remote-messaging-entity-picker-btn"
                    className={`p-2 rounded-sm border transition cursor-pointer shrink-0 ${
                      (mentionPickerOpen && mentionTab !== 'model') || selectedEntities.length > 0
                        ? 'border-amber-400 bg-amber-500/20 text-amber-200'
                        : 'border-[var(--atax-theme-node-border)] bg-[var(--atax-theme-canvas)] text-[var(--atax-theme-text)] hover:border-amber-400 hover:text-amber-300'
                    }`}
                  >
                    <Hash className="w-4 h-4" />
                  </button>
                  <button
                    type="button"
                    onClick={() => setPollBuilderOpen(true)}
                    title="Create a planning poll"
                    data-testid="remote-messaging-poll-btn"
                    className="p-2 rounded-sm border border-[var(--atax-theme-node-border)] bg-[var(--atax-theme-canvas)] text-[var(--atax-theme-text)] hover:border-indigo-400 hover:text-indigo-300 transition cursor-pointer shrink-0"
                  >
                    <BarChart3 className="w-4 h-4" />
                  </button>
                  <button
                    type="button"
                    onClick={() => setQnrBuilderOpen(true)}
                    title="Create a planning questionnaire"
                    data-testid="remote-messaging-questionnaire-btn"
                    className="p-2 rounded-sm border border-[var(--atax-theme-node-border)] bg-[var(--atax-theme-canvas)] text-[var(--atax-theme-text)] hover:border-cyan-400 hover:text-cyan-300 transition cursor-pointer shrink-0"
                  >
                    <ClipboardList className="w-4 h-4" />
                  </button>
                  <button
                    type="button"
                    onClick={() => setComposerPreviewOpen((p) => !p)}
                    title="Preview pasted Markdown or HTML"
                    data-testid="remote-messaging-preview-btn"
                    className={`p-2 rounded-sm border transition cursor-pointer shrink-0 ${
                      composerPreviewOpen
                        ? 'border-cyan-400 bg-cyan-500/20 text-cyan-200'
                        : 'border-[var(--atax-theme-node-border)] bg-[var(--atax-theme-canvas)] text-[var(--atax-theme-text)] hover:border-cyan-400 hover:text-cyan-300'
                    }`}
                  >
                    <Eye className="w-4 h-4" />
                  </button>
                  <div className="relative flex-1 min-w-0">
                    <textarea
                      ref={textareaRef}
                      rows={1}
                      value={draft}
                      onChange={handleDraftChange}
                      onKeyDown={handleKeyDown}
                      placeholder={`Message ${activeHeaderTitle} · paste Markdown/HTML, @model, or #vision/#goal/#task…`}
                      disabled={sending}
                      data-testid="remote-messaging-composer"
                      className="w-full resize-none max-h-36 px-3.5 py-2 pr-14 text-xs sm:text-sm bg-[var(--atax-theme-canvas)] border border-[var(--atax-theme-node-border)] rounded-sm text-[var(--atax-theme-node-text)] placeholder:text-[var(--atax-theme-text)]/45 focus:outline-none focus:border-[var(--atax-theme-accent)]"
                    />
                    {draft.trim().length > 0 && looksLikeHtmlFragment(draft) && (
                      <span className="absolute right-2 bottom-2.5 px-1.5 py-0.5 rounded bg-cyan-500/20 border border-cyan-400/40 text-[9px] font-mono text-cyan-200 pointer-events-none">
                        HTML
                      </span>
                    )}
                  </div>
                  <button
                    type="submit"
                    disabled={sending || !draft.trim()}
                    data-testid="remote-messaging-send"
                    className="px-4 py-2 rounded-sm bg-[var(--atax-theme-accent)] text-[#140D0B] font-mono text-xs font-semibold uppercase tracking-wider inline-flex items-center gap-1.5 disabled:opacity-45 disabled:cursor-not-allowed cursor-pointer shrink-0"
                  >
                    {sending ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Send className="w-3.5 h-3.5" />}
                    Send
                  </button>
                </form>
              </div>
                </div>

                {browserPaneOpen && (
                  <aside
                    data-testid="remote-messaging-browser-pane"
                    className="w-full lg:w-[46%] lg:min-w-[400px] lg:max-w-[640px] h-[48vh] lg:h-full border-t lg:border-t-0 lg:border-l border-[var(--atax-theme-node-border)] bg-[var(--atax-theme-canvas)] flex flex-col min-h-0 overflow-hidden shrink-0"
                  >
                    <BrowserWorkspaceView
                      embedded
                      refreshTick={refreshTick}
                      scopedWorkerId={selectedWorker ? getWorkerId(selectedWorker) : null}
                      scopedChannelTitle={activeHeaderTitle}
                      initialSessionId={initialBrowserSessionId}
                      initialAutoLive={initialBrowserAutoLive}
                      initialProviderSessionId={initialBrowserProviderSessionId}
                      initialStartUrl={initialBrowserStartUrl}
                      onClosePane={() => setBrowserPaneOpen(false)}
                      onSessionCountChange={setBrowserSessionCounts}
                    />
                  </aside>
                )}
              </div>
            </>
          )}
        </section>
      </div>

      {/* Create Group Channel Modal */}
      {createGroupOpen && (
        <div className="fixed inset-0 z-50 bg-black/70 backdrop-blur-xs flex items-center justify-center p-4">
          <form
            onSubmit={(e) => void handleCreateGroup(e)}
            className="w-full max-w-md rounded-xl border border-indigo-400/40 bg-slate-950 text-slate-100 shadow-2xl overflow-hidden"
          >
            <div className="px-4 py-3 border-b border-slate-800 flex items-center justify-between">
              <div className="flex items-center gap-2 text-sm font-semibold">
                <Hash className="w-4 h-4 text-indigo-400" />
                Create Group Channel
              </div>
              <button
                type="button"
                onClick={() => setCreateGroupOpen(false)}
                className="text-slate-400 hover:text-white cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="p-4 space-y-3">
              <div>
                <label className="block text-[11px] font-mono uppercase text-slate-400 mb-1">
                  Channel Name
                </label>
                <input
                  type="text"
                  required
                  value={newGroupName}
                  onChange={(e) => setNewGroupName(e.target.value)}
                  placeholder="e.g. architecture-planning"
                  className="w-full px-3 py-2 text-xs bg-slate-900 border border-slate-700 rounded text-slate-100 focus:outline-none focus:border-indigo-400"
                />
              </div>
              <div>
                <label className="block text-[11px] font-mono uppercase text-slate-400 mb-1">
                  Topic (optional)
                </label>
                <input
                  type="text"
                  value={newGroupTopic}
                  onChange={(e) => setNewGroupTopic(e.target.value)}
                  placeholder="Collaborate with remotes, MCP agents & LLMs"
                  className="w-full px-3 py-2 text-xs bg-slate-900 border border-slate-700 rounded text-slate-100 focus:outline-none focus:border-indigo-400"
                />
              </div>
              <div>
                <label className="block text-[11px] font-mono uppercase text-slate-400 mb-1.5">
                  Add ATAX Remote Members ({newGroupMembers.length} selected)
                </label>
                {workers.length === 0 ? (
                  <p className="text-xs text-slate-500">
                    No paired ATAX Remotes yet — you can still create this channel for MCP agents &amp; LLMs and add remotes later.
                  </p>
                ) : (
                  <div className="max-h-40 overflow-y-auto space-y-1.5">
                    {workers.map((w) => {
                      const id = getWorkerId(w);
                      const checked = newGroupMembers.includes(id);
                      return (
                        <button
                          key={id}
                          type="button"
                          onClick={() =>
                            setNewGroupMembers((prev) =>
                              prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]
                            )
                          }
                          className={`w-full text-left px-3 py-2 rounded-lg border flex items-center justify-between text-xs transition cursor-pointer ${
                            checked
                              ? 'bg-indigo-500/20 border-indigo-400 text-indigo-100'
                              : 'bg-slate-900 border-slate-800 text-slate-300 hover:border-slate-600'
                          }`}
                        >
                          <span className="flex items-center gap-2 min-w-0">
                            <WorkerPlatformIcon platform={w.platform} className="w-3.5 h-3.5 shrink-0" />
                            <span className="truncate">{w.hostname || id}</span>
                          </span>
                          <span className="flex items-center gap-2 shrink-0">
                            <span className={`w-2 h-2 rounded-full ${w.online ? 'bg-emerald-400' : 'bg-zinc-500'}`} />
                            {checked && <Check className="w-3.5 h-3.5 text-indigo-300" />}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>
            </div>
            <div className="px-4 py-3 border-t border-slate-800 flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => setCreateGroupOpen(false)}
                className="px-3 py-1.5 rounded text-xs text-slate-300 hover:text-white cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={groupSaving || !newGroupName.trim()}
                className="px-4 py-1.5 rounded bg-indigo-500 hover:bg-indigo-400 text-white text-xs font-semibold disabled:opacity-45 cursor-pointer"
              >
                {groupSaving ? 'Creating…' : 'Create Group'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Create Poll Modal */}
      {pollBuilderOpen && (
        <div className="fixed inset-0 z-50 bg-black/70 backdrop-blur-xs flex items-center justify-center p-4">
          <form
            onSubmit={(e) => void handleSendPoll(e)}
            className="w-full max-w-md rounded-xl border border-indigo-400/40 bg-slate-950 text-slate-100 shadow-2xl overflow-hidden"
          >
            <div className="px-4 py-3 border-b border-slate-800 flex items-center justify-between">
              <div className="flex items-center gap-2 text-sm font-semibold">
                <BarChart3 className="w-4 h-4 text-indigo-400" />
                Create Planning Poll
              </div>
              <button
                type="button"
                onClick={() => setPollBuilderOpen(false)}
                className="text-slate-400 hover:text-white cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="p-4 space-y-3">
              <div>
                <label className="block text-[11px] font-mono uppercase text-slate-400 mb-1">
                  Question
                </label>
                <input
                  type="text"
                  required
                  value={pollQuestion}
                  onChange={(e) => setPollQuestion(e.target.value)}
                  placeholder="e.g. Which approach should we ship first?"
                  className="w-full px-3 py-2 text-xs bg-slate-900 border border-slate-700 rounded text-slate-100 focus:outline-none focus:border-indigo-400"
                />
              </div>
              <div className="space-y-1.5">
                <div className="flex items-center justify-between">
                  <label className="text-[11px] font-mono uppercase text-slate-400">Options</label>
                  <button
                    type="button"
                    onClick={() => pollOptions.length < 8 && setPollOptions((prev) => [...prev, ''])}
                    className="text-[11px] text-indigo-300 hover:text-indigo-200 inline-flex items-center gap-1 cursor-pointer"
                  >
                    <Plus className="w-3 h-3" /> Add Option
                  </button>
                </div>
                {pollOptions.map((opt, idx) => (
                  <div key={idx} className="flex items-center gap-1.5">
                    <input
                      type="text"
                      required={idx < 2}
                      value={opt}
                      onChange={(e) =>
                        setPollOptions((prev) => prev.map((v, i) => (i === idx ? e.target.value : v)))
                      }
                      placeholder={`Option ${idx + 1}`}
                      className="flex-1 px-3 py-1.5 text-xs bg-slate-900 border border-slate-700 rounded text-slate-100 focus:outline-none focus:border-indigo-400"
                    />
                    {pollOptions.length > 2 && (
                      <button
                        type="button"
                        onClick={() => setPollOptions((prev) => prev.filter((_, i) => i !== idx))}
                        className="p-1.5 text-slate-400 hover:text-rose-400 cursor-pointer"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    )}
                  </div>
                ))}
              </div>
              <label className="inline-flex items-center gap-2 text-xs text-slate-300 cursor-pointer">
                <input
                  type="checkbox"
                  checked={pollAllowMultiple}
                  onChange={(e) => setPollAllowMultiple(e.target.checked)}
                />
                Allow multiple selections
              </label>
            </div>
            <div className="px-4 py-3 border-t border-slate-800 flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => setPollBuilderOpen(false)}
                className="px-3 py-1.5 rounded text-xs text-slate-300 hover:text-white cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={sending || !pollQuestion.trim() || pollOptions.filter((o) => o.trim()).length < 2}
                className="px-4 py-1.5 rounded bg-indigo-500 hover:bg-indigo-400 text-white text-xs font-semibold disabled:opacity-45 cursor-pointer"
              >
                Post Poll
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Create Planning Questionnaire Modal */}
      {qnrBuilderOpen && (
        <div className="fixed inset-0 z-50 bg-black/70 backdrop-blur-xs flex items-center justify-center p-4">
          <form
            onSubmit={(e) => void handleSendQuestionnaire(e)}
            className="w-full max-w-xl max-h-[85vh] flex flex-col rounded-xl border border-cyan-400/40 bg-slate-950 text-slate-100 shadow-2xl overflow-hidden"
          >
            <div className="px-4 py-3 border-b border-slate-800 flex items-center justify-between shrink-0">
              <div className="flex items-center gap-2 text-sm font-semibold">
                <ClipboardList className="w-4 h-4 text-cyan-400" />
                Create Planning Questionnaire
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => {
                    setQnrTitle('Sprint & Architecture Alignment');
                    setQnrDescription('Quick structured input from humans and agents before locking the plan.');
                    setQnrQuestions([
                      {
                        id: 'q_1',
                        prompt: 'Primary priority for this milestone?',
                        type: 'single_choice',
                        required: true,
                        optionsText: 'Speed to ship, Reliability, UX Polish, Cost Efficiency',
                      },
                      {
                        id: 'q_2',
                        prompt: 'Which areas need agent support?',
                        type: 'multi_choice',
                        required: false,
                        optionsText: 'Backend API, Frontend UI, Mobile Apps, Testing & QA',
                      },
                      {
                        id: 'q_3',
                        prompt: 'Confidence in current scope (1-5)',
                        type: 'rating',
                        required: true,
                        optionsText: '',
                      },
                      {
                        id: 'q_4',
                        prompt: 'Any blockers or constraints to note?',
                        type: 'text',
                        required: false,
                        optionsText: '',
                      },
                    ]);
                  }}
                  className="px-2 py-1 rounded text-[10px] font-mono bg-cyan-500/15 text-cyan-200 border border-cyan-400/35 hover:bg-cyan-500/25 cursor-pointer"
                >
                  Load Planning Template
                </button>
                <button
                  type="button"
                  onClick={() => setQnrBuilderOpen(false)}
                  className="text-slate-400 hover:text-white cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            </div>

            <div className="p-4 space-y-3 overflow-y-auto flex-1">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                <div>
                  <label className="block text-[11px] font-mono uppercase text-slate-400 mb-1">
                    Title
                  </label>
                  <input
                    type="text"
                    required
                    value={qnrTitle}
                    onChange={(e) => setQnrTitle(e.target.value)}
                    placeholder="e.g. Release Planning Check-In"
                    className="w-full px-3 py-2 text-xs bg-slate-900 border border-slate-700 rounded text-slate-100 focus:outline-none focus:border-cyan-400"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-mono uppercase text-slate-400 mb-1">
                    Description (optional)
                  </label>
                  <input
                    type="text"
                    value={qnrDescription}
                    onChange={(e) => setQnrDescription(e.target.value)}
                    placeholder="Short goal or context…"
                    className="w-full px-3 py-2 text-xs bg-slate-900 border border-slate-700 rounded text-slate-100 focus:outline-none focus:border-cyan-400"
                  />
                </div>
              </div>

              <div className="space-y-2.5">
                <div className="flex items-center justify-between">
                  <label className="text-[11px] font-mono uppercase text-slate-400">
                    Questions ({qnrQuestions.length})
                  </label>
                  <button
                    type="button"
                    onClick={() =>
                      qnrQuestions.length < 10 &&
                      setQnrQuestions((prev) => [
                        ...prev,
                        {
                          id: `q_${prev.length + 1}`,
                          prompt: '',
                          type: 'text',
                          required: false,
                          optionsText: 'Option 1, Option 2',
                        },
                      ])
                    }
                    className="text-[11px] text-cyan-300 hover:text-cyan-200 inline-flex items-center gap-1 cursor-pointer"
                  >
                    <Plus className="w-3 h-3" /> Add Question
                  </button>
                </div>

                {qnrQuestions.map((q, idx) => (
                  <div key={idx} className="rounded-lg border border-slate-800 bg-slate-900/60 p-3 space-y-2">
                    <div className="flex items-center gap-2">
                      <span className="font-mono text-[10px] text-cyan-300">Q{idx + 1}</span>
                      <input
                        type="text"
                        required
                        value={q.prompt}
                        onChange={(e) =>
                          setQnrQuestions((prev) =>
                            prev.map((item, i) => (i === idx ? { ...item, prompt: e.target.value } : item))
                          )
                        }
                        placeholder="Question prompt…"
                        className="flex-1 px-2.5 py-1.5 text-xs bg-slate-950 border border-slate-700 rounded text-slate-100 focus:outline-none focus:border-cyan-400"
                      />
                      {qnrQuestions.length > 1 && (
                        <button
                          type="button"
                          onClick={() => setQnrQuestions((prev) => prev.filter((_, i) => i !== idx))}
                          className="p-1 text-slate-400 hover:text-rose-400 cursor-pointer"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      )}
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                      <select
                        value={q.type}
                        onChange={(e) =>
                          setQnrQuestions((prev) =>
                            prev.map((item, i) =>
                              i === idx
                                ? { ...item, type: e.target.value as ChatQuestionnaireQuestion['type'] }
                                : item
                            )
                          )
                        }
                        className="px-2 py-1 text-[11px] bg-slate-950 border border-slate-700 rounded text-slate-200"
                      >
                        <option value="single_choice">Single Choice</option>
                        <option value="multi_choice">Multi Choice</option>
                        <option value="rating">Rating (1–5)</option>
                        <option value="boolean">Yes / No</option>
                        <option value="text">Short Text</option>
                      </select>
                      <label className="inline-flex items-center gap-1.5 text-[11px] text-slate-300 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={q.required}
                          onChange={(e) =>
                            setQnrQuestions((prev) =>
                              prev.map((item, i) => (i === idx ? { ...item, required: e.target.checked } : item))
                            )
                          }
                        />
                        Required
                      </label>
                    </div>
                    {(q.type === 'single_choice' || q.type === 'multi_choice') && (
                      <input
                        type="text"
                        value={q.optionsText}
                        onChange={(e) =>
                          setQnrQuestions((prev) =>
                            prev.map((item, i) => (i === idx ? { ...item, optionsText: e.target.value } : item))
                          )
                        }
                        placeholder="Comma-separated options (e.g. Option A, Option B, Option C)"
                        className="w-full px-2.5 py-1.5 text-[11px] bg-slate-950 border border-slate-700 rounded text-slate-200 focus:outline-none focus:border-cyan-400"
                      />
                    )}
                  </div>
                ))}
              </div>
            </div>

            <div className="px-4 py-3 border-t border-slate-800 flex items-center justify-end gap-2 shrink-0">
              <button
                type="button"
                onClick={() => setQnrBuilderOpen(false)}
                className="px-3 py-1.5 rounded text-xs text-slate-300 hover:text-white cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={sending || !qnrTitle.trim() || !qnrQuestions.some((q) => q.prompt.trim())}
                className="px-4 py-1.5 rounded bg-cyan-500 hover:bg-cyan-400 text-slate-950 text-xs font-semibold disabled:opacity-45 cursor-pointer"
              >
                Post Questionnaire
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
