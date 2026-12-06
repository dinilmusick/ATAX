import React, { useCallback, useEffect, useState } from 'react';
import { Loader2, RefreshCw } from 'lucide-react';
import type {
  AgentAttentionBeacon,
  AttachedCapabilityItem,
  CapabilityRecord,
  CapabilitySuggestionItem,
  GroupingBoxItem,
  StickyNoteItem,
  VisionGraphNodeData,
  VisionsGoalsSubstrateResponse,
} from '../types/substrate';
import {
  pullVisualStateFromServer,
  loadAttachedCapabilities,
  loadGroupingBoxes,
  loadStickyNotes,
  saveAttachedCapabilities,
  syncVisualStateToServer,
} from '../utils/graphAnnotations';
import {
  VisionsDomainSpace3D,
  type SpaceHierarchyScope,
} from './VisionsDomainSpace3D';

interface VisionsGoalsGraphViewProps {
  refreshTick?: number;
  onLoadingChange?: (loading: boolean) => void;
}

export function VisionsGoalsGraphView({
  refreshTick = 0,
  onLoadingChange,
}: VisionsGoalsGraphViewProps) {
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [substrate, setSubstrate] = useState<VisionsGoalsSubstrateResponse | null>(null);
  const [capabilities, setCapabilities] = useState<CapabilityRecord[]>([]);
  const [groupBoxes, setGroupBoxes] = useState<GroupingBoxItem[]>(() => loadGroupingBoxes());
  const [stickyNotes, setStickyNotes] = useState<StickyNoteItem[]>(() => loadStickyNotes());
  const [agentAttention, setAgentAttention] = useState<AgentAttentionBeacon | null>(null);
  const [attachedCapabilities, setAttachedCapabilities] = useState<AttachedCapabilityItem[]>(() =>
    loadAttachedCapabilities(),
  );
  const [scope, setScope] = useState<SpaceHierarchyScope>({ level: 'root' });
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null);

  const loadData = useCallback(async () => {
    setLoading(true);
    onLoadingChange?.(true);
    setError(null);
    try {
      const [graphRes, capsRes, visualRes] = await Promise.all([
        fetch('/api/substrate/visions-goals', { cache: 'no-store' }),
        fetch('/api/substrate/capabilities', { cache: 'no-store' }).catch(() => null),
        fetch('/api/substrate/visual-state', { cache: 'no-store' }).catch(() => null),
        pullVisualStateFromServer().catch(() => null),
      ]);
      if (!graphRes.ok) {
        const body = await graphRes.json().catch(() => ({}));
        throw new Error(body?.error || `Failed to load visions graph (HTTP ${graphRes.status})`);
      }
      const graphData = (await graphRes.json()) as VisionsGoalsSubstrateResponse;
      setSubstrate(graphData);
      if (capsRes && capsRes.ok) {
        const capsData = await capsRes.json().catch(() => ({}));
        if (Array.isArray(capsData?.capabilities)) {
          setCapabilities(capsData.capabilities as CapabilityRecord[]);
        }
      }
      if (visualRes && visualRes.ok) {
        const vData = await visualRes.json().catch(() => ({}));
        if (Array.isArray(vData?.stickyNotes)) {
          setStickyNotes(vData.stickyNotes as StickyNoteItem[]);
        } else {
          setStickyNotes(loadStickyNotes());
        }
        setAgentAttention((vData?.agentAttention as AgentAttentionBeacon | null) ?? null);
      } else {
        setStickyNotes(loadStickyNotes());
      }
      setGroupBoxes(loadGroupingBoxes());
      setAttachedCapabilities(loadAttachedCapabilities());
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load Visions 3D Domain Space.');
    } finally {
      setLoading(false);
      onLoadingChange?.(false);
    }
  }, [onLoadingChange]);

  useEffect(() => {
    void loadData();
  }, [loadData, refreshTick]);

  // Live SSE substrate refresh (event-driven, zero polling)
  useEffect(() => {
    if (typeof EventSource === 'undefined') return;
    let source: EventSource | null = null;
    try {
      source = new EventSource('/api/substrate/events');
      source.addEventListener('substrate', () => {
        void loadData();
      });
    } catch {
      // Ignore SSE errors in unsupported environments
    }
    return () => {
      source?.close();
    };
  }, [loadData]);

  const handleAttachCapability = useCallback(
    async (vision: VisionGraphNodeData, suggestion: CapabilitySuggestionItem) => {
      const attachment: AttachedCapabilityItem = {
        id: `attcap-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        scopeKey: `visions:vision:${vision.id}`,
        kind: 'capability',
        targetId: suggestion.capabilityId,
        targetSlug: suggestion.capabilitySlug,
        title: suggestion.capabilityName,
        description: suggestion.description,
        x: 320,
        y: 260,
      };
      setAttachedCapabilities((prev) => {
        const next = [...prev, attachment];
        saveAttachedCapabilities(next);
        return next;
      });
      syncVisualStateToServer();
    },
    [],
  );

  const handleUpdateNodeTags = useCallback(
    async (level: 'vision' | 'goal' | 'task', nodeId: string, tags: string[]) => {
      await fetch('/api/substrate/worksockets/domain-tags', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ socketType: level, socketId: nodeId, domainTags: tags }),
      }).catch(() => undefined);
      await loadData();
    },
    [loadData],
  );

  if (loading && !substrate) {
    return (
      <div className="flex items-center justify-center w-full h-[calc(100vh-112px)] min-h-[640px] border border-[var(--atax-theme-node-border)] bg-[var(--atax-theme-canvas)] text-[var(--atax-theme-text-muted)] gap-2 text-xs font-mono">
        <Loader2 className="w-4 h-4 animate-spin text-[var(--atax-theme-accent)]" />
        <span>Entering 3D Domain Space…</span>
      </div>
    );
  }

  if (error && !substrate) {
    return (
      <div className="flex flex-col items-center justify-center w-full h-[calc(100vh-112px)] min-h-[640px] border border-[var(--atax-theme-node-border)] bg-[var(--atax-theme-canvas)] text-[var(--atax-theme-text)] gap-3 p-6 text-center">
        <p className="text-sm font-medium">{error}</p>
        <button
          type="button"
          onClick={() => void loadData()}
          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded border border-[var(--atax-theme-node-border)] text-xs font-mono hover:bg-white/10"
        >
          <RefreshCw className="w-3.5 h-3.5" />
          Retry
        </button>
      </div>
    );
  }

  return (
    <div className="flex flex-col w-full h-[calc(100vh-112px)] min-h-[680px] border border-[var(--atax-theme-node-border)] bg-[var(--atax-theme-canvas)] overflow-hidden">
      <div className="relative flex-1">
        <VisionsDomainSpace3D
          scope={scope}
          visions={substrate?.visions ?? []}
          goals={substrate?.goals ?? []}
          tasks={substrate?.tasks ?? []}
          edges={substrate?.edges ?? []}
          groupBoxes={groupBoxes}
          stickyNotes={stickyNotes}
          agentAttention={agentAttention}
          capabilities={capabilities}
          attachedCapabilities={attachedCapabilities}
          selectedNodeId={selectedNodeId}
          onSelectNode={setSelectedNodeId}
          onScopeChange={setScope}
          onAttachCapability={handleAttachCapability}
          onUpdateNodeTags={handleUpdateNodeTags}
        />
      </div>
    </div>
  );
}
