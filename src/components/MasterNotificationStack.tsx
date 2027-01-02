import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Bell,
  ChevronDown,
  ChevronUp,
  GripHorizontal,
  MessageSquare,
  RefreshCw,
  ShieldAlert,
  X,
} from 'lucide-react';
import { useSubstrateEvents } from '../hooks/useSubstrateEvents';
import {
  loadDismissedNotificationIds,
  saveDismissedNotificationIds,
} from '../utils/masterCanvas';
import type { ActiveTab } from '../types/substrate';
import { BaseTransparentWidget } from './ui/BaseTransparentWidget';
import { isParticipantGroupForWorker } from '../utils/remoteClientMode';

export interface MasterNotificationItem {
  id: string;
  source: 'message' | 'approval';
  title: string;
  subtitle: string;
  body: string;
  timestamp: string | null;
  urgent?: boolean;
  channelId?: string;
}

export interface MasterNotificationStackProps {
  refreshTick?: number;
  onNavigateTab?: (tab: ActiveTab) => void;
  onDragHandlePointerDown?: (event: React.PointerEvent<HTMLDivElement>) => void;
  isRemote?: boolean;
  remoteWorkerId?: string | null;
}

interface RawGroup {
  groupId?: string;
  name?: string;
  memberWorkerIds?: string[];
}

interface RawWorker {
  worker_id?: string;
  hostname?: string;
  display_name?: string;
  online?: boolean;
}

interface RawMessage {
  id?: string;
  workerId?: string;
  channelId?: string;
  senderType?: string;
  senderLabel?: string;
  body?: string;
  deliveryStatus?: string;
  createdAt?: string;
  metadata?: {
    groupName?: string;
  };
}

interface RawApproval {
  id?: string;
  title?: string;
  action_type?: string;
  target_resource?: string;
  reason?: string;
  status?: string;
  created_at?: string;
}

function formatRelativeTime(iso: string | null): string {
  if (!iso) return 'now';
  const ts = Date.parse(iso);
  if (!Number.isFinite(ts)) return 'now';
  const diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (diffSec < 45) return 'now';
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr}h`;
  const diffDay = Math.floor(diffHr / 24);
  return `${diffDay}d`;
}

function summarizeMessageBody(body: string): string {
  const plain = body
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!plain) return 'New message';
  return plain.length > 110 ? `${plain.slice(0, 107)}…` : plain;
}

/**
 * iOS Lock Screen-inspired frosted notification stack showing live Agora
 * messages and pending action approvals. Strictly surfaces real backend records
 * without fabricated messages.
 */
export function MasterNotificationStack({
  refreshTick = 0,
  onNavigateTab,
  onDragHandlePointerDown,
  isRemote = false,
  remoteWorkerId = null,
}: MasterNotificationStackProps) {
  const [items, setItems] = useState<MasterNotificationItem[]>([]);
  const [dismissedIds, setDismissedIds] = useState<string[]>(() => loadDismissedNotificationIds());
  const [expanded, setExpanded] = useState(false);
  const [loading, setLoading] = useState(false);
  const [backendOffline, setBackendOffline] = useState(false);
  const [ledgerUnconfigured, setLedgerUnconfigured] = useState(false);
  const [tick, setTick] = useState(0);
  const isFetchingRef = useRef(false);
  const unavailableRoutesRef = useRef<Set<string>>(new Set());
  const sseDebounceRef = useRef<number | null>(null);

  const loadNotifications = useCallback(async (opts?: { forceRetryUnavailable?: boolean }) => {
    if (isFetchingRef.current) return;
    if (opts?.forceRetryUnavailable) {
      unavailableRoutesRef.current.clear();
    }
    isFetchingRef.current = true;
    setLoading(true);
    try {
      const skipApprovals = unavailableRoutesRef.current.has('approvals');
      const skipGroups = unavailableRoutesRef.current.has('groups');
      const skipMessages = unavailableRoutesRef.current.has('messages');

      const cleanRemoteWorkerId = (remoteWorkerId || '').trim();
      const groupsUrl = isRemote
        ? cleanRemoteWorkerId
          ? `/api/substrate/remote-chat-groups?workerId=${encodeURIComponent(cleanRemoteWorkerId)}&limit=100`
          : null
        : '/api/substrate/remote-chat-groups?limit=100';

      const [approvalsRes, groupsRes, workersRes] = await Promise.allSettled([
        skipApprovals || isRemote
          ? Promise.resolve(null)
          : fetch('/api/agora/approvals?status=pending&limit=15', { credentials: 'include' }),
        skipGroups || !groupsUrl
          ? Promise.resolve(null)
          : fetch(groupsUrl, { cache: 'no-store' }),
        isRemote
          ? Promise.resolve(null)
          : fetch('/api/substrate/remote-compute-environments', { cache: 'no-store' }),
      ]);

      const nextItems: MasterNotificationItem[] = [];
      let anySucceeded = false;
      let sawUnconfigured503 = false;

      if (approvalsRes.status === 'fulfilled' && approvalsRes.value) {
        if (approvalsRes.value.status === 404) {
          unavailableRoutesRef.current.add('approvals');
        } else if (approvalsRes.value.status === 503) {
          sawUnconfigured503 = true;
        } else if (approvalsRes.value.ok) {
          anySucceeded = true;
          const data = (await approvalsRes.value.json().catch(() => ({}))) as {
            approvals?: RawApproval[];
          };
          const approvals = Array.isArray(data.approvals) ? data.approvals : [];
          for (const appr of approvals) {
            if (!appr?.id || appr.status !== 'pending') continue;
            nextItems.push({
              id: `approval:${appr.id}`,
              source: 'approval',
              title: appr.title || 'Action approval required',
              subtitle: appr.action_type || 'Agora',
              body: appr.reason || appr.target_resource || 'Review pending confirmation in Agora.',
              timestamp: appr.created_at ?? null,
              urgent: true,
            });
          }
        }
      }

      const channels: Array<{ id: string; isGroup: boolean; label: string }> = [];

      if (groupsRes.status === 'fulfilled' && groupsRes.value) {
        if (groupsRes.value.status === 404) {
          unavailableRoutesRef.current.add('groups');
        } else if (groupsRes.value.status === 503) {
          sawUnconfigured503 = true;
        } else if (groupsRes.value.ok) {
          anySucceeded = true;
          const data = (await groupsRes.value.json().catch(() => ({}))) as { groups?: RawGroup[] };
          const rawGroups = Array.isArray(data.groups) ? data.groups : [];
          const groups = isRemote
            ? rawGroups.filter((g) => isParticipantGroupForWorker(g, cleanRemoteWorkerId))
            : rawGroups;
          for (const g of groups.slice(0, 4)) {
            if (g?.groupId) {
              channels.push({ id: g.groupId, isGroup: true, label: g.name || 'Group Chat' });
            }
          }
        }
      }

      if (isRemote) {
        if (cleanRemoteWorkerId) {
          anySucceeded = true;
          channels.unshift({
            id: cleanRemoteWorkerId,
            isGroup: false,
            label: 'ATAVerse Cloud',
          });
        }
      } else if (workersRes.status === 'fulfilled' && workersRes.value) {
        if (workersRes.value.status === 503) {
          sawUnconfigured503 = true;
        } else if (workersRes.value.ok) {
          anySucceeded = true;
          const data = (await workersRes.value.json().catch(() => ({}))) as { workers?: RawWorker[] };
          const workers = Array.isArray(data.workers) ? data.workers : [];
          const sortedWorkers = [...workers].sort((a, b) => Number(Boolean(b.online)) - Number(Boolean(a.online)));
          for (const w of sortedWorkers.slice(0, 4)) {
            const id = String(w.worker_id || w.hostname || '').trim();
            if (id) {
              channels.push({
                id,
                isGroup: false,
                label: w.display_name || w.hostname || id,
              });
            }
          }
        }
      }

      if (channels.length > 0 && !skipMessages) {
        const probeChannel = channels[0];
        const probeParam = probeChannel.isGroup ? 'groupId' : 'workerId';
        const probeRes = await fetch(
          `/api/substrate/remote-worker-messages?${probeParam}=${encodeURIComponent(probeChannel.id)}&limit=4`,
          { cache: 'no-store' },
        ).catch(() => null);

        if (probeRes?.status === 404) {
          unavailableRoutesRef.current.add('messages');
        } else if (probeRes?.ok) {
          const probePayload = (await probeRes.json().catch(() => ({}))) as { messages?: RawMessage[] };
          const probeMsgs = Array.isArray(probePayload.messages) ? probePayload.messages : [];
          nextItems.push(
            ...probeMsgs
              .filter((m) => m?.id && m.senderType !== 'owner')
              .map((m) => ({
                id: `msg:${m.id}`,
                source: 'message' as const,
                title: m.senderLabel || m.metadata?.groupName || probeChannel.label,
                subtitle: probeChannel.label,
                body: summarizeMessageBody(String(m.body || '')),
                timestamp: m.createdAt ?? null,
                channelId: probeChannel.id,
              })),
          );

          const remainingChannels = channels.slice(1, 6);
          if (remainingChannels.length > 0) {
            const msgResults = await Promise.allSettled(
              remainingChannels.map(async (ch) => {
                const paramKey = ch.isGroup ? 'groupId' : 'workerId';
                const res = await fetch(
                  `/api/substrate/remote-worker-messages?${paramKey}=${encodeURIComponent(ch.id)}&limit=4`,
                  { cache: 'no-store' },
                );
                if (!res.ok) return [] as MasterNotificationItem[];
                const payload = (await res.json().catch(() => ({}))) as { messages?: RawMessage[] };
                const msgs = Array.isArray(payload.messages) ? payload.messages : [];
                return msgs
                  .filter((m) => m?.id && m.senderType !== 'owner')
                  .map((m) => ({
                    id: `msg:${m.id}`,
                    source: 'message' as const,
                    title: m.senderLabel || m.metadata?.groupName || ch.label,
                    subtitle: ch.label,
                    body: summarizeMessageBody(String(m.body || '')),
                    timestamp: m.createdAt ?? null,
                    channelId: ch.id,
                  }));
              }),
            );
            for (const result of msgResults) {
              if (result.status === 'fulfilled') {
                nextItems.push(...result.value);
              }
            }
          }
        }
      }

      nextItems.sort((a, b) => {
        if (Boolean(a.urgent) !== Boolean(b.urgent)) return a.urgent ? -1 : 1;
        const tsA = a.timestamp ? Date.parse(a.timestamp) || 0 : 0;
        const tsB = b.timestamp ? Date.parse(b.timestamp) || 0 : 0;
        return tsB - tsA;
      });

      setItems(nextItems.slice(0, 24));
      setLedgerUnconfigured(!anySucceeded && sawUnconfigured503);
      setBackendOffline(!anySucceeded);
    } catch {
      setBackendOffline(true);
    } finally {
      setLoading(false);
      isFetchingRef.current = false;
    }
  }, [isRemote, remoteWorkerId]);

  useEffect(() => {
    void loadNotifications();
    const poll = window.setInterval(() => {
      void loadNotifications();
    }, 30_000);
    const relTimer = window.setInterval(() => setTick((v) => v + 1), 30_000);
    return () => {
      window.clearInterval(poll);
      window.clearInterval(relTimer);
      if (sseDebounceRef.current != null) {
        window.clearTimeout(sseDebounceRef.current);
      }
    };
  }, [loadNotifications, refreshTick]);

  useSubstrateEvents({
    tables: ['atax_remote_messages', 'atax_remote_chat_groups'],
    onEvent: () => {
      if (sseDebounceRef.current != null) {
        window.clearTimeout(sseDebounceRef.current);
      }
      sseDebounceRef.current = window.setTimeout(() => {
        void loadNotifications();
      }, 1500);
    },
  });

  const visibleItems = useMemo(() => {
    const dismissed = new Set(dismissedIds);
    return items.filter((item) => !dismissed.has(item.id));
  }, [items, dismissedIds]);

  const handleDismiss = (id: string) => {
    setDismissedIds((prev) => {
      const next = Array.from(new Set([...prev, id]));
      saveDismissedNotificationIds(next);
      return next;
    });
  };

  const handleClearAll = () => {
    const next = Array.from(new Set([...dismissedIds, ...visibleItems.map((i) => i.id)]));
    setDismissedIds(next);
    saveDismissedNotificationIds(next);
  };

  const previewItems = expanded ? visibleItems : visibleItems.slice(0, 1);
  const stackedRemainder = Math.max(0, visibleItems.length - 1);

  return (
    <BaseTransparentWidget
      as="section"
      variant="seamless"
      aria-label="Messages notifications"
      data-testid="master-notifications-stack"
      data-rel-tick={tick}
      className="w-[332px] max-w-[calc(100vw-2rem)] select-none"
    >
      {/* Header / Drag Handle */}
      <div
        onPointerDown={onDragHandlePointerDown}
        className={`flex items-center justify-between gap-2 px-1 pb-2 text-white/80 ${
          onDragHandlePointerDown ? 'cursor-grab active:cursor-grabbing' : ''
        }`}
      >
        <div className="flex items-center gap-1.5 min-w-0">
          <GripHorizontal className="w-3.5 h-3.5 text-white/40 shrink-0" aria-hidden="true" />
          <Bell className="w-3.5 h-3.5 text-white/70 shrink-0" aria-hidden="true" />
          <h2
            className="font-sans text-[11px] font-semibold tracking-[0.06em] uppercase text-white/85 leading-none"
            style={{ fontFamily: 'var(--atax-theme-font-body)' }}
          >
            Notifications
          </h2>
          {visibleItems.length > 0 && (
            <span className="ml-1 text-[10px] tabular-nums text-white/55 leading-none">
              {visibleItems.length}
            </span>
          )}
        </div>
        <div className="flex items-center gap-1 shrink-0" onPointerDown={(e) => e.stopPropagation()}>
          <button
            type="button"
            aria-label="Refresh notifications"
            title="Refresh"
            onClick={() => void loadNotifications({ forceRetryUnavailable: true })}
            className="inline-flex h-6 w-6 items-center justify-center rounded-md text-white/55 hover:bg-white/10 hover:text-white transition-colors cursor-pointer"
          >
            <RefreshCw className={`w-3 h-3 ${loading ? 'animate-spin' : ''}`} />
          </button>
          {visibleItems.length > 1 && (
            <button
              type="button"
              aria-label={expanded ? 'Collapse notifications stack' : 'Expand notifications stack'}
              onClick={() => setExpanded((v) => !v)}
              className="inline-flex h-6 w-6 items-center justify-center rounded-md text-white/55 hover:bg-white/10 hover:text-white transition-colors cursor-pointer"
            >
              {expanded ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
            </button>
          )}
          {visibleItems.length > 0 && (
            <button
              type="button"
              aria-label="Clear notifications"
              title="Clear all"
              onClick={handleClearAll}
              className="px-1.5 h-6 rounded-md text-[10px] font-medium text-white/60 hover:bg-white/10 hover:text-white transition-colors cursor-pointer"
            >
              Clear
            </button>
          )}
        </div>
      </div>

      {/* Borderless floating rows */}
      {visibleItems.length === 0 ? (
        <div className="px-1 py-1.5">
          <div className="flex items-center gap-2.5">
            <MessageSquare className="w-3.5 h-3.5 text-white/45 shrink-0" aria-hidden="true" />
            <div className="min-w-0 flex-1">
              <p className="text-[12px] font-medium text-white/75 leading-tight">
                {loading
                  ? 'Checking messages…'
                  : ledgerUnconfigured
                    ? 'Cloud messaging not configured'
                    : backendOffline
                      ? 'Notifications offline'
                      : 'All caught up'}
              </p>
              <p className="mt-0.5 text-[11px] text-white/40 leading-snug">
                {ledgerUnconfigured
                  ? 'Connect your cloud workspace to stream live Agora alerts.'
                  : backendOffline
                    ? 'Unable to reach Agora messages right now.'
                    : 'No unread messages or pending approvals.'}
              </p>
            </div>
            {onNavigateTab && (
              <button
                type="button"
                onClick={() => onNavigateTab('messages')}
                className="shrink-0 px-1.5 py-1 text-[10px] font-medium text-white/55 hover:text-white transition-colors cursor-pointer"
              >
                Open
              </button>
            )}
          </div>
        </div>
      ) : (
        <div className="relative space-y-2.5 max-h-[300px] overflow-y-auto pr-0.5">
          {previewItems.map((item) => (
            <div
              key={item.id}
              data-testid={`master-notif-card-${item.source}`}
              className="group relative px-1 py-1 transition-opacity hover:opacity-100"
            >
              <div className="flex items-start gap-2.5">
                <button
                  type="button"
                  onClick={() => onNavigateTab?.('messages')}
                  className="flex flex-1 items-start gap-2.5 text-left min-w-0 cursor-pointer"
                >
                  <div className="mt-0.5 shrink-0 text-white/65">
                    {item.source === 'approval' ? (
                      <ShieldAlert className="w-3.5 h-3.5 text-white/85" aria-hidden="true" />
                    ) : (
                      <MessageSquare className="w-3.5 h-3.5 text-white/60" aria-hidden="true" />
                    )}
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="flex items-baseline justify-between gap-2">
                      <p className="text-[12px] font-medium text-white/88 truncate">
                        {item.title}
                      </p>
                      <span className="text-[10px] tabular-nums text-white/38 shrink-0">
                        {formatRelativeTime(item.timestamp)}
                      </span>
                    </div>
                    <p className="text-[10px] text-white/42 truncate leading-tight">
                      {item.subtitle}
                    </p>
                    <p className="mt-0.5 text-[11px] text-white/70 line-clamp-2 leading-snug">
                      {item.body}
                    </p>
                  </div>
                </button>
                <button
                  type="button"
                  aria-label={`Dismiss notification ${item.title}`}
                  onClick={() => handleDismiss(item.id)}
                  className="opacity-45 group-hover:opacity-100 inline-flex h-5 w-5 items-center justify-center text-white/50 hover:text-white transition-colors cursor-pointer shrink-0"
                >
                  <X className="w-3 h-3" />
                </button>
              </div>
            </div>
          ))}

          {!expanded && stackedRemainder > 0 && (
            <button
              type="button"
              onClick={() => setExpanded(true)}
              aria-label={`Show ${stackedRemainder} more notification${stackedRemainder === 1 ? '' : 's'}`}
              className="block w-full px-1 py-0.5 text-left text-[10px] font-medium text-white/45 hover:text-white/85 transition-colors tabular-nums cursor-pointer"
            >
              +{stackedRemainder} more notification{stackedRemainder === 1 ? '' : 's'}
            </button>
          )}
        </div>
      )}
    </BaseTransparentWidget>
  );
}
