import React, { useCallback, useEffect, useState } from 'react';
import {
  Brain,
  Plus,
  Minus,
  Trash2,
  Sparkles,
  History,
  BookmarkPlus,
  RotateCcw,
  X,
} from 'lucide-react';
import { ConstellationTile, ConstellationTileGrid } from './ConstellationTileGrid';
import { VisionsGoalsGraphView } from './VisionsGoalsGraphView';
import { WorkingBrainMixerPanel } from './WorkingBrainMixerPanel';
import type { BrainDistortionMask, BrainGraphRecord, BrainMountOp } from '../types/substrate';
import { Button } from './ui/Button';
import { WorkingBrainsPanel } from './WorkingBrainsPanel';

interface BrainSummaryRecord extends BrainGraphRecord {
  stickyNoteCount?: number;
  customVisionCount?: number;
  edgeCount?: number;
  topTags?: string[];
}

const BRAIN_ACCENT_SWATCHES = ['#E04819', '#10B981', '#38BDF8', '#A78BFA', '#F59E0B', '#EC4899'];

const FALLBACK_DEFAULT_BRAIN: BrainSummaryRecord = {
  id: 'brain-default',
  name: 'Primary Brain',
  description: 'Default semantic vision graph and 64D spatial memory substrate.',
  kind: 'long_term',
  scopeKey: 'visions:root',
  color: '#E04819',
  tags: [],
  isDefault: true,
  createdAt: new Date(0).toISOString(),
  updatedAt: new Date(0).toISOString(),
};

export interface BrainsViewProps {
  refreshTick?: number;
  onLoadingChange?: (loading: boolean) => void;
}

export function BrainsView({ refreshTick = 0, onLoadingChange }: BrainsViewProps) {
  const [brains, setBrains] = useState<BrainSummaryRecord[]>([FALLBACK_DEFAULT_BRAIN]);
  const [workingBrain, setWorkingBrain] = useState<BrainSummaryRecord | null>(null);
  const [workingBrains, setWorkingBrains] = useState<BrainSummaryRecord[]>([]);
  const [workingBrainsLoading, setWorkingBrainsLoading] = useState(false);
  const [history, setHistory] = useState<BrainSummaryRecord[]>([]);
  const [showHistory, setShowHistory] = useState(false);
  const [showMixer, setShowMixer] = useState(false);
  const [consolidateNotice, setConsolidateNotice] = useState<string | null>(null);
  const [activeBrain, setActiveBrain] = useState<BrainSummaryRecord | null>(null);
  const [selectedBrainId, setSelectedBrainId] = useState<string | null>(null);
  const [selectedBrainId, setSelectedBrainId] = useState<string | null>(null);
  const [isCreating, setIsCreating] = useState(false);
  const [isPromoting, setIsPromoting] = useState(false);
  const [promoteName, setPromoteName] = useState('');
  const [promoteDesc, setPromoteDesc] = useState('');
  const [promoteIsGuardrail, setPromoteIsGuardrail] = useState(false);
  const [newName, setNewName] = useState('');
  const [newDescription, setNewDescription] = useState('');
  const [newTags, setNewTags] = useState('');
  const [newColor, setNewColor] = useState(BRAIN_ACCENT_SWATCHES[1]);
  const [error, setError] = useState<string | null>(null);

  const syncUpdatedWorkingBrain = useCallback((updated: BrainSummaryRecord) => {
    setWorkingBrain((prev) => (prev?.id === updated.id ? updated : prev));
    setWorkingBrains((prev) => {
      const idx = prev.findIndex((b) => b.id === updated.id);
      if (idx === -1) return [...prev, updated];
      const next = [...prev];
      next[idx] = updated;
      return next;
    });
  }, []);

  const loadBrains = useCallback(async () => {
    onLoadingChange?.(true);
    setWorkingBrainsLoading(true);
    setError(null);
    try {
      const res = await fetch('/api/domain-space/brains');
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      if (Array.isArray(data?.brains) && data.brains.length > 0) {
        setBrains(data.brains);
      } else {
        setBrains([FALLBACK_DEFAULT_BRAIN]);
      }
      const nextWorkingList: BrainSummaryRecord[] = Array.isArray(data?.workingBrains)
        ? (data.workingBrains.length ? data.workingBrains : (data?.workingBrain ? [data.workingBrain] : []))
        : (data?.workingBrain ? [data.workingBrain] : []);
      setWorkingBrains(nextWorkingList);
      setWorkingBrain((prev) => {
        if (!prev) return null;
        return nextWorkingList.find((brain) => brain.id === prev.id) || null;
      });
      if (Array.isArray(data?.history)) {
        setHistory(data.history);
      }
    } catch (err) {
      setBrains((prev) => (prev.length > 0 ? prev : [FALLBACK_DEFAULT_BRAIN]));
      setError(err instanceof Error ? err.message : 'Unable to load Brains');
    } finally {
      setWorkingBrainsLoading(false);
      onLoadingChange?.(false);
    }
  }, [onLoadingChange]);

  useEffect(() => {
    void loadBrains();
  }, [loadBrains, refreshTick]);

  useEffect(() => {
    const refreshOnFocus = () => { void loadBrains(); };
    window.addEventListener('focus', refreshOnFocus);
    return () => window.removeEventListener('focus', refreshOnFocus);
  }, [loadBrains]);

  // This is a local UI view choice only. Working Brains are independent peers;
  // there is no globally active/authoritative Working Brain to mutate.
  const handleSelectWorkingBrain = async (workingBrainId: string) => {
    const selected = workingBrains.find((brain) => brain.id === workingBrainId);
    if (!selected) {
      setError('Working Brain is no longer in the current collection. Refresh and try again.');
      return;
    }
    setWorkingBrain(selected);
    setError(null);
  };

  const handleCreateWorkingBrain = async (input: { name: string; description: string; tags?: string[] }) => {
    setError(null);
    const res = await fetch('/api/domain-space/brains/working/create', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...input, select: false }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data?.error || 'Failed to create Working Brain');
    if (Array.isArray(data?.workingBrains)) setWorkingBrains(data.workingBrains);
    else await loadBrains();
  };

  const handleUpdateWorkingBrain = async (
    id: string,
    patch: { name?: string; description?: string; tags?: string[] },
  ) => {
    setError(null);
    const res = await fetch('/api/domain-space/brains/working/update', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ workingBrainId: id, ...patch }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data?.error || 'Failed to update Working Brain');
    if (Array.isArray(data?.workingBrains)) {
      setWorkingBrains(data.workingBrains);
    }
    if (data?.workingBrain && data.workingBrain.id === workingBrain?.id) {
      setWorkingBrain(data.workingBrain);
    }
  };

  const handleCreateBrain = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = newName.trim();
    if (!trimmed) return;
    setError(null);
    try {
      const parsedTags = newTags
        .split(',')
        .map((t) => t.trim().toLowerCase())
        .filter(Boolean);
      const res = await fetch('/api/domain-space/brains', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: trimmed,
          description: newDescription.trim(),
          color: newColor,
          tags: parsedTags,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data?.error || 'Failed to create Brain');
      if (Array.isArray(data?.brains)) {
        setBrains(data.brains);
      } else if (data?.brain) {
        setBrains((prev) => [...prev, data.brain]);
      }
      setNewName('');
      setNewDescription('');
      setNewTags('');
      setIsCreating(false);
      if (data?.brain) {
        setActiveBrain(data.brain);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to create Brain');
    }
  };

  const handleDeleteBrain = async (e: React.MouseEvent, brain: BrainSummaryRecord) => {
    e.stopPropagation();
    if (brain.isDefault) return;
    if (!window.confirm(`Delete Brain "${brain.name}" and its scoped nodes?`)) return;
    try {
      const res = await fetch(`/api/domain-space/brains/${encodeURIComponent(brain.id)}`, {
        method: 'DELETE',
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data?.error || 'Failed to delete Brain');
      if (Array.isArray(data?.brains)) {
        setBrains(data.brains);
      } else {
        setBrains((prev) => prev.filter((b) => b.id !== brain.id));
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to delete Brain');
    }
  };

  const handleMountIntoWorking = async (
    e: React.MouseEvent,
    brainId: string,
    op: BrainMountOp,
    weight = 1.0,
  ) => {
    e.stopPropagation();
    if (!workingBrain) {
      setError('Select a Working Brain tile before composing its context.');
      return;
    }
    setError(null);
    try {
      const res = await fetch('/api/domain-space/brains/working/mount', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ workingBrainId: workingBrain.id, brainId, op, weight }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data?.error || 'Failed to mount Brain');
      if (data?.workingBrain) syncUpdatedWorkingBrain(data.workingBrain);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to mount Brain');
    }
  };

  const handleUnmountFromWorking = async (e: React.MouseEvent, brainId: string) => {
    e.stopPropagation();
    if (!workingBrain) {
      setError('Select a Working Brain tile before changing its mounted brains.');
      return;
    }
    setError(null);
    try {
      const res = await fetch('/api/domain-space/brains/working/unmount', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ workingBrainId: workingBrain.id, brainId }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data?.error || 'Failed to unmount Brain');
      if (data?.workingBrain) syncUpdatedWorkingBrain(data.workingBrain);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to unmount Brain');
    }
  };

  const handleUpsertMask = async (mask: Partial<BrainDistortionMask> & { anchorTags: string[] }) => {
    if (!workingBrain) {
      setError('Select a Working Brain tile before editing its masks.');
      return;
    }
    setError(null);
    try {
      const res = await fetch('/api/domain-space/brains/working/masks', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...mask, workingBrainId: workingBrain.id }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data?.error || 'Failed to save mask');
      if (data?.workingBrain) syncUpdatedWorkingBrain(data.workingBrain);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to save semantic zone mask');
    }
  };

  const handleDeleteMask = async (maskId: string) => {
    if (!workingBrain) {
      setError('Select a Working Brain tile before editing its masks.');
      return;
    }
    setError(null);
    try {
      const res = await fetch(`/api/domain-space/brains/working/masks/${encodeURIComponent(maskId)}?workingBrainId=${encodeURIComponent(workingBrain.id)}`, {
        method: 'DELETE',
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data?.error || 'Failed to delete mask');
      if (data?.workingBrain) syncUpdatedWorkingBrain(data.workingBrain);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to delete semantic zone mask');
    }
  };

  const handleEjectWorking = async (workingBrainId: string) => {
    if (!workingBrainId) return;
    setError(null);
    try {
      const res = await fetch('/api/domain-space/brains/working/eject', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ workingBrainId }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data?.error || 'Failed to eject Working Brain');
      setWorkingBrain((prev) => (prev?.id === workingBrainId ? null : prev));
      if (Array.isArray(data?.workingBrains)) setWorkingBrains(data.workingBrains);
      else setWorkingBrains((prev) => prev.filter((brain) => brain.id !== workingBrainId));
      if (Array.isArray(data?.history)) setHistory(data.history);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to eject Working Brain');
    }
  };

  const handlePromoteWorking = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!workingBrain) {
      setError('Select a Working Brain tile before saving it as a Persistent Brain.');
      return;
    }
    const trimmed = promoteName.trim();
    if (!trimmed) return;
    setError(null);
    try {
      const res = await fetch('/api/domain-space/brains/working/promote', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          workingBrainId: workingBrain.id,
          name: trimmed,
          description: promoteDesc.trim(),
          isGuardrail: promoteIsGuardrail,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data?.error || 'Failed to save Working Brain as Long-Term Preset');
      if (Array.isArray(data?.brains)) setBrains(data.brains);
      setConsolidateNotice(`Saved Working Brain as new Long-Term Brain preset "${trimmed}".`);
      setPromoteName('');
      setPromoteDesc('');
      setPromoteIsGuardrail(false);
      setIsPromoting(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to save as Long-Term Brain');
    }
  };

  const handleSetAutoMountMode = async (mode: 'off' | 'suggest' | 'auto', workingBrainId = workingBrain?.id) => {
    if (!workingBrainId) {
      setError('Select a Working Brain tile before changing its router mode.');
      return;
    }
    setError(null);
    try {
      const res = await fetch('/api/domain-space/brains/working/route', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ workingBrainId, autoMountMode: mode }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data?.error || 'Failed to update Brain Router mode');
      if (data?.workingBrain) syncUpdatedWorkingBrain(data.workingBrain);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to update Brain Router mode');
    }
  };

  const handleUpdatePresetFromWorking = async (e: React.MouseEvent, targetBrainId: string) => {
    e.stopPropagation();
    if (!workingBrain) {
      setError('Select a Working Brain tile before consolidating it into a Persistent Brain.');
      return;
    }
    setError(null);
    setConsolidateNotice(null);
    try {
      const res = await fetch('/api/domain-space/brains/working/consolidate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ workingBrainId: workingBrain.id, targetBrainId }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data?.error || 'Failed to update Long-Term Brain preset');
      const d = data?.diff || {};
      setConsolidateNotice(
        `Updated preset "${data?.targetBrainName || targetBrainId}" from Working Brain: +${d.newMemoriesCount || 0} memories, +${d.newVoluntaryWiresCount || 0} wires, +${(d.newTags || []).length} tags.`
      );
      void loadBrains();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to update Long-Term Brain preset');
    }
  };

  const handleRestoreEpisodic = async (historyId: string) => {
    setError(null);
    try {
      const res = await fetch(`/api/domain-space/brains/history/${encodeURIComponent(historyId)}/restore`, {
        method: 'POST',
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data?.error || 'Failed to restore episodic Brain');
      if (data?.workingBrain) {
        setWorkingBrain(data.workingBrain);
        setWorkingBrains((prev) => [...prev.filter((brain) => brain.id !== data.workingBrain.id), data.workingBrain]);
      }
      if (Array.isArray(data?.history)) setHistory(data.history);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to restore episodic Brain');
    }
  };

  if (activeBrain) {
    return (
      <div
        className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-3 sm:p-5"
        onClick={() => setActiveBrain(null)}
      >
        <section
          role="dialog"
          aria-modal="true"
          aria-label={`Brain details: ${activeBrain.name}`}
          className="flex h-[94vh] w-full max-w-[1600px] flex-col overflow-hidden rounded-sm border border-[var(--atax-theme-node-border)] bg-[var(--atax-theme-canvas)] shadow-2xl"
          onClick={(event) => event.stopPropagation()}
        >
          <div className="flex shrink-0 items-center justify-between gap-3 border-b border-[var(--atax-theme-node-border)] bg-[var(--atax-theme-canvas-panel)] px-4 py-2">
            <div className="min-w-0">
              <div className="text-xs font-semibold text-[var(--atax-theme-node-text)]">{activeBrain.name}</div>
              <div className="text-[10px] font-mono text-[var(--atax-theme-text-muted)]">Brain details and controls</div>
            </div>
            <Button variant="secondary" size="sm" onClick={() => setActiveBrain(null)} aria-label="Close Brain details">
              <X className="h-3.5 w-3.5" />
              Close
            </Button>
          </div>
          <div className="min-h-0 flex-1 overflow-auto">
            <VisionsGoalsGraphView
              refreshTick={refreshTick}
              onLoadingChange={onLoadingChange}
              brainId={activeBrain.id}
              brainName={activeBrain.name}
              brainScopeKey={activeBrain.scopeKey}
              activeBrain={activeBrain}
              allBrains={[...brains, ...(workingBrain ? [workingBrain] : [])]}
              onBackToBrains={() => {
                setActiveBrain(null);
                void loadBrains();
              }}
            />
          </div>
        </section>
      </div>
    );
  }

  const mountedList = workingBrain?.mounts || [];

  return (
    <div className="flex-1 flex flex-col gap-4" data-testid="brains-tile-menu">
      <div className="flex flex-wrap items-center justify-between gap-3 border border-[var(--atax-theme-node-border)] bg-[var(--atax-theme-canvas-panel)] px-4 py-3 rounded-sm">
        <div className="flex items-center gap-3">
          <div className="w-9 h-9 rounded-sm border border-[var(--atax-theme-accent)]/50 bg-[var(--atax-theme-accent-soft)] flex items-center justify-center text-[var(--atax-theme-accent)]">
            <Brain className="w-5 h-5" />
          </div>
          <h1 className="font-display text-base font-bold uppercase tracking-[0.12em] text-[var(--atax-theme-node-text)]">
            Brains
          </h1>
        </div>

        <div className="flex items-center gap-2">
          <Button
            variant="secondary"
            size="sm"
            onClick={() => setShowHistory((v) => !v)}
            className="gap-1.5 font-mono text-xs uppercase tracking-wider"
          >
            <History className="w-3.5 h-3.5" />
            30d History ({history.length})
          </Button>
          <span className="font-mono text-[10px] uppercase tracking-wider text-[var(--atax-theme-text-muted)] px-2 py-1 border border-[var(--atax-theme-node-border)] rounded-xs">
            {brains.length} Long-Term
          </span>
          <Button
            variant="accent"
            size="sm"
            onClick={() => setIsCreating((v) => !v)}
            className="gap-1.5 font-mono text-xs uppercase tracking-wider"
          >
            <Plus className="w-3.5 h-3.5" />
            New Brain
          </Button>
        </div>
      </div>

      {error && (
        <div className="px-3 py-2 rounded-xs border border-red-500/40 bg-red-950/40 font-mono text-xs text-red-200">
          {error}
        </div>
      )}

      <WorkingBrainsPanel
        brains={workingBrains}
        selectedId={workingBrain?.id || null}
        loading={workingBrainsLoading}
        error={error}
        onSelect={handleSelectWorkingBrain}
        onCreate={handleCreateWorkingBrain}
        onUpdate={handleUpdateWorkingBrain}
        onRefresh={loadBrains}
        notice={consolidateNotice}
        onOpen={(id) => {
          const selected = workingBrains.find((brain) => brain.id === id);
          if (selected) {
            setWorkingBrain(selected);
            setActiveBrain(selected);
          }
        }}
        onMixer={(id) => {
          const selected = workingBrains.find((brain) => brain.id === id);
          if (selected) {
            setWorkingBrain(selected);
            setShowMixer(true);
          }
        }}
        onPromote={(id) => {
          const selected = workingBrains.find((brain) => brain.id === id);
          if (!selected) return;
          setWorkingBrain(selected);
          setPromoteName((selected.mounts || []).length > 0 ? (selected.mounts || []).map((mount) => mount.name).join(' + ') : 'Custom Brain');
          setPromoteDesc(selected.description || '');
          setIsPromoting((value) => !value);
        }}
        onEject={(id) => handleEjectWorking(id)}
        onSetAutoMountMode={(id, mode) => handleSetAutoMountMode(mode, id)}
      />

      {isPromoting && (
        <form
          onSubmit={handlePromoteWorking}
          className="border border-emerald-500/50 bg-[var(--atax-theme-canvas-panel)] p-3.5 rounded-sm flex flex-wrap items-center gap-2.5"
        >
          <input
            type="text"
            required
            value={promoteName}
            onChange={(e) => setPromoteName(e.target.value)}
            placeholder="Long-Term Brain name..."
            className="flex-1 min-w-[180px] px-3 py-1.5 text-xs font-mono rounded-xs border border-[var(--atax-theme-node-border)] bg-[var(--atax-theme-canvas)] text-[var(--atax-theme-node-text)]"
          />
          <input
            type="text"
            value={promoteDesc}
            onChange={(e) => setPromoteDesc(e.target.value)}
            placeholder="What kind of work is this Long-Term Brain preset for?"
            className="flex-1 min-w-[200px] px-3 py-1.5 text-xs font-mono rounded-xs border border-[var(--atax-theme-node-border)] bg-[var(--atax-theme-canvas)] text-[var(--atax-theme-node-text)]"
          />
          <label className="inline-flex items-center gap-1.5 font-mono text-[10px] uppercase text-[var(--atax-theme-text-muted)] cursor-pointer select-none">
            <input
              type="checkbox"
              checked={promoteIsGuardrail}
              onChange={(e) => setPromoteIsGuardrail(e.target.checked)}
              className="accent-sky-400"
            />
            Guardrail
          </label>
          <Button type="submit" variant="accent" size="sm" className="font-mono text-xs uppercase">
            Save New Preset
          </Button>
          <Button type="button" variant="secondary" size="sm" onClick={() => setIsPromoting(false)} className="font-mono text-xs uppercase">
            Cancel
          </Button>
        </form>
      )}

      {showHistory && (
        <div
          data-testid="episodic-history-panel"
          className="border border-[var(--atax-theme-node-border)] bg-[var(--atax-theme-canvas-panel)] rounded-sm p-3.5 flex flex-col gap-2"
        >
          <div className="flex items-center justify-between">
            <span className="font-display text-xs font-bold uppercase tracking-wider text-[var(--atax-theme-node-text)] flex items-center gap-1.5">
              <History className="w-3.5 h-3.5 text-[var(--atax-theme-accent)]" />
              Episodic Working Brain History (Last 30 Days)
            </span>
            <button
              type="button"
              onClick={() => setShowHistory(false)}
              className="font-mono text-[10px] uppercase text-[var(--atax-theme-text-muted)] hover:text-[var(--atax-theme-node-text)] cursor-pointer"
            >
              Close
            </button>
          </div>
          {history.length === 0 ? (
            <p className="font-mono text-[11px] text-[var(--atax-theme-text-muted)]">
              No ejected Working Brains in the last 30 days.
            </p>
          ) : (
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2">
              {history.map((entry) => (
                <div
                  key={entry.id}
                  className="border border-[var(--atax-theme-node-border)] bg-[var(--atax-theme-canvas)] rounded-xs p-2.5 flex items-center justify-between gap-2"
                >
                  <div className="min-w-0">
                    <div className="font-display text-xs font-semibold text-[var(--atax-theme-node-text)] truncate">
                      {entry.name}
                    </div>
                    <div className="font-mono text-[10px] text-[var(--atax-theme-text-muted)] truncate">
                      {(entry.mounts || []).length} mounted · {entry.archivedAt ? new Date(entry.archivedAt).toLocaleDateString() : ''}
                    </div>
                  </div>
                  <Button
                    variant="secondary"
                    size="sm"
                    onClick={() => void handleRestoreEpisodic(entry.id)}
                    className="gap-1 font-mono text-[10px] uppercase shrink-0"
                  >
                    <RotateCcw className="w-3 h-3" />
                    Load
                  </Button>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {isCreating && (
        <form
          onSubmit={handleCreateBrain}
          className="border border-[var(--atax-theme-accent)]/60 bg-[var(--atax-theme-canvas-panel)] p-4 rounded-sm flex flex-col gap-3"
        >
          <div className="flex items-center justify-between">
            <span className="font-display text-xs font-bold uppercase tracking-wider text-[var(--atax-theme-accent)] flex items-center gap-1.5">
              <Sparkles className="w-3.5 h-3.5" />
              Create New Long-Term Brain
            </span>
            <button
              type="button"
              onClick={() => setIsCreating(false)}
              className="font-mono text-[10px] uppercase text-[var(--atax-theme-text-muted)] hover:text-[var(--atax-theme-node-text)] cursor-pointer"
            >
              Cancel
            </button>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <input
              type="text"
              required
              value={newName}
              onChange={(e) => setNewName(e.target.value)}
              placeholder="Brain name (e.g. Audio DSP R&D)"
              className="px-3 py-2 text-xs font-mono rounded-xs border border-[var(--atax-theme-node-border)] bg-[var(--atax-theme-canvas)] text-[var(--atax-theme-node-text)] focus:outline-none focus:border-[var(--atax-theme-accent)]"
            />
            <input
              type="text"
              value={newDescription}
              onChange={(e) => setNewDescription(e.target.value)}
              placeholder="Short description..."
              className="px-3 py-2 text-xs font-mono rounded-xs border border-[var(--atax-theme-node-border)] bg-[var(--atax-theme-canvas)] text-[var(--atax-theme-node-text)] focus:outline-none focus:border-[var(--atax-theme-accent)]"
            />
            <input
              type="text"
              value={newTags}
              onChange={(e) => setNewTags(e.target.value)}
              placeholder="Tags (comma-separated, e.g. dsp, audio)"
              className="px-3 py-2 text-xs font-mono rounded-xs border border-[var(--atax-theme-node-border)] bg-[var(--atax-theme-canvas)] text-[var(--atax-theme-node-text)] focus:outline-none focus:border-[var(--atax-theme-accent)]"
            />
          </div>
          <div className="flex items-center justify-between gap-3">
            <div className="flex items-center gap-1.5">
              <span className="font-mono text-[10px] uppercase text-[var(--atax-theme-text-muted)] mr-1">
                Accent:
              </span>
              {BRAIN_ACCENT_SWATCHES.map((hex) => (
                <button
                  key={hex}
                  type="button"
                  onClick={() => setNewColor(hex)}
                  style={{ backgroundColor: hex }}
                  className={`w-4 h-4 rounded-full cursor-pointer transition-transform ${
                    newColor === hex ? 'ring-2 ring-white scale-110' : 'opacity-70 hover:opacity-100'
                  }`}
                  aria-label={`Accent color ${hex}`}
                />
              ))}
            </div>
            <Button type="submit" variant="accent" size="sm" className="font-mono text-xs uppercase">
              Create & Open Brain
            </Button>
          </div>
        </form>
      )}

      {/* Long-Term Brains Grid (Standard DND-Kit Two-Half Tiles) */}
      <div className="flex-1 border border-[var(--atax-theme-node-border)] bg-[var(--atax-theme-canvas-panel)]/50 rounded-sm overflow-y-auto">
        <ConstellationTileGrid
          items={brains}
          ariaLabel="Long-term Brains tile menu"
          constellationForItem={(brain) => ({ id: brain.isDefault ? "system" : "custom", label: brain.isDefault ? "System Brain" : "Long-term Brains" })}
          onReorder={(reorderedIds) => {
            setBrains((prev) => {
              const map = new Map(prev.map((b) => [b.id, b]));
              return reorderedIds.map((id) => map.get(id)).filter(Boolean) as BrainSummaryRecord[];
            });
          }}
          trailingSlot={
            <Button
              variant="tile"
              size="tile"
              data-add-brain-tile="true"
              onClick={() => setIsCreating(true)}
              aria-label="New Brain"
              title="New Brain"
              className="border-dashed text-[var(--atax-theme-accent)] items-center justify-center"
            >
              <Plus className="w-7 h-7" />
            </Button>
          }
          renderTile={(brain) => {
            const mounted = mountedList.find((m) => m.brainId === brain.id);
            return (
              <ConstellationTile
                key={brain.id}
                id={brain.id}
                title={brain.name}
                ariaLabel={`Brain tile ${brain.name}`}
                selected={selectedBrainId === brain.id}
                onClick={() => setSelectedBrainId(brain.id)}
                onDoubleClick={() => setActiveBrain(brain)}
                dataAttributes={{ 'data-brain-id': brain.id }}
                className={`bg-[var(--atax-theme-canvas-panel-strong)] transition-colors ${
                  mounted
                    ? mounted.op === 'subtract'
                      ? 'border-rose-500/70'
                      : 'border-emerald-500/70'
                    : 'border-[var(--atax-theme-node-border)] hover:border-[var(--atax-theme-accent)]'
                }`}
                body={
                  <div className="relative h-full w-full flex flex-row items-center gap-2">
                    <div className="absolute top-0 right-0 z-10 flex items-center gap-0.5 opacity-80 group-hover:opacity-100">
                      <span
                        role="button"
                        tabIndex={0}
                        aria-label={`Add ${brain.name} to Working Brain`}
                        title={`Add ${brain.name} distortion to Working Brain`}
                        onClick={(e) => void handleMountIntoWorking(e, brain.id, 'add')}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' || e.key === ' ') {
                            void handleMountIntoWorking(e as unknown as React.MouseEvent, brain.id, 'add');
                          }
                        }}
                        className="p-0.5 rounded-xs text-[var(--atax-theme-text-muted)] hover:text-emerald-400 cursor-pointer"
                      >
                        <Plus className="w-3 h-3" />
                      </span>
                      <span
                        role="button"
                        tabIndex={0}
                        aria-label={`Subtract ${brain.name} from Working Brain`}
                        title={`Subtract ${brain.name} distortion from Working Brain`}
                        onClick={(e) => void handleMountIntoWorking(e, brain.id, 'subtract')}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' || e.key === ' ') {
                            void handleMountIntoWorking(e as unknown as React.MouseEvent, brain.id, 'subtract');
                          }
                        }}
                        className="p-0.5 rounded-xs text-[var(--atax-theme-text-muted)] hover:text-rose-400 cursor-pointer"
                      >
                        <Minus className="w-3 h-3" />
                      </span>
                      <span
                        role="button"
                        tabIndex={0}
                        aria-label={`Merge Working Brain learnings into ${brain.name}`}
                        title={`Merge new Working Brain memories & wires into preset "${brain.name}"`}
                        onClick={(e) => void handleUpdatePresetFromWorking(e, brain.id)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' || e.key === ' ') {
                            void handleUpdatePresetFromWorking(e as unknown as React.MouseEvent, brain.id);
                          }
                        }}
                        className="p-0.5 rounded-xs text-[var(--atax-theme-text-muted)] hover:text-sky-400 cursor-pointer"
                      >
                        <BookmarkPlus className="w-3 h-3" />
                      </span>
                      {!brain.isDefault && (
                        <span
                          role="button"
                          tabIndex={0}
                          aria-label={`Delete ${brain.name}`}
                          title={`Delete ${brain.name}`}
                          onClick={(e) => void handleDeleteBrain(e, brain)}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter' || e.key === ' ') {
                              void handleDeleteBrain(e as unknown as React.MouseEvent, brain);
                            }
                          }}
                          className="p-0.5 text-[var(--atax-theme-text-muted)] hover:text-[#B91C1C] cursor-pointer"
                        >
                          <Trash2 className="w-3 h-3" />
                        </span>
                      )}
                    </div>
                    <div className="w-1/2 h-full flex items-center justify-center shrink-0 overflow-hidden">
                      <Brain
                        className="w-10 h-10 shrink-0"
                        style={{ color: brain.color || 'var(--atax-theme-accent)' }}
                        aria-hidden="true"
                      />
                    </div>
                    <div className="w-1/2 h-full flex flex-col justify-center min-w-0 overflow-hidden pr-1 text-left gap-1">
                      <div
                        className="atax-text-node-title font-semibold text-xs leading-tight text-[var(--atax-theme-node-text)] truncate"
                        title={brain.name}
                      >
                        {brain.name}
                      </div>
                      <p className="font-mono text-[10px] leading-snug text-[var(--atax-theme-text-muted)] line-clamp-3">
                        {brain.description || '64D semantic brain'}
                      </p>
                    </div>
                  </div>
                }
              />
            );
          }}
        />
      </div>

      {showMixer && workingBrain && (
        <WorkingBrainMixerPanel
          workingBrain={workingBrain}
          longTermBrains={brains}
          onClose={() => setShowMixer(false)}
          onMountOrUpdate={async (brainId, op, weight) => {
            await handleMountIntoWorking(
              { stopPropagation: () => undefined } as unknown as React.MouseEvent,
              brainId,
              op,
              weight,
            );
          }}
          onUnmount={async (brainId) => {
            await handleUnmountFromWorking(
              { stopPropagation: () => undefined } as unknown as React.MouseEvent,
              brainId,
            );
          }}
          onUpsertMask={handleUpsertMask}
          onDeleteMask={handleDeleteMask}
          onOpenPromote={() => {
            setPromoteName(mountedList.length > 0 ? mountedList.map((m) => m.name).join(' + ') : 'Custom Brain');
            setPromoteDesc(workingBrain.description || '');
            setIsPromoting(true);
          }}
        />
      )}
    </div>
  );
}

export default BrainsView;
