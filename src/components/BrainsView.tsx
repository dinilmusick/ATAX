import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Brain,
  Plus,
  Minus,
  Trash2,
  Sparkles,
  History,
  BookmarkPlus,
  RotateCcw,
  RefreshCw,
  Sliders,
  LogOut,
  Pencil,
  Check,
  X,
  Shuffle,
  Link2,
  Network,
  Database,
  GitBranch,
  Layers,
  Cpu,
} from 'lucide-react';
import {
  ConstellationTileGrid,
  type ConstellationMenuGroup,
  type ConstellationMenuItem,
} from './ConstellationTileGrid';
import { VisionsGoalsGraphView } from './VisionsGoalsGraphView';
import { WorkingBrainMixerPanel } from './WorkingBrainMixerPanel';
import type { BrainDistortionMask, BrainGraphRecord, BrainMountOp } from '../types/substrate';
import { Button } from './ui/Button';
import { shortConstellationLabel } from '../utils/constellationLayout';
import {
  normalizeBrainRecord,
  normalizeBrainsResponse,
  type ConstellationBrainSummary,
} from '../utils/constellationData';

type BrainSummaryRecord = ConstellationBrainSummary;

const BRAIN_ACCENT_SWATCHES = ['#E04819', '#10B981', '#38BDF8', '#A78BFA', '#F59E0B', '#EC4899'];

function workingBrainIcon(brain: BrainSummaryRecord, index: number) {
  const haystack = `${brain.name} ${brain.description || ''} ${(brain.tags || []).join(' ')}`.toLowerCase();
  if (haystack.includes('integra') || haystack.includes('shuffle') || haystack.includes('sync')) {
    return <Shuffle className="w-5 h-5" aria-hidden="true" />;
  }
  if (haystack.includes('hela') || haystack.includes('health') || haystack.includes('care')) {
    return <Brain className="w-5 h-5" aria-hidden="true" />;
  }
  if (haystack.includes('hydra') || haystack.includes('hydrive') || haystack.includes('storage') || haystack.includes('db')) {
    return <Database className="w-5 h-5" aria-hidden="true" />;
  }
  if (haystack.includes('reorg') || haystack.includes('skipo') || haystack.includes('link')) {
    return <Link2 className="w-5 h-5" aria-hidden="true" />;
  }
  if (haystack.includes('remote') || haystack.includes('chat') || haystack.includes('session')) {
    return <Network className="w-5 h-5" aria-hidden="true" />;
  }
  if (haystack.includes('3.0') || haystack.includes('arch') || haystack.includes('hierarchy')) {
    return <GitBranch className="w-5 h-5" aria-hidden="true" />;
  }
  const palette = [Shuffle, Cpu, Brain, Link2, Network, Database, GitBranch, Layers];
  const Icon = palette[index % palette.length];
  return <Icon className="w-5 h-5" aria-hidden="true" />;
}

export interface BrainsViewProps {
  refreshTick?: number;
  onLoadingChange?: (loading: boolean) => void;
  overlayTopOffsetPx?: number;
}

export function BrainsView({ refreshTick = 0, onLoadingChange, overlayTopOffsetPx = 114 }: BrainsViewProps) {
  const [brains, setBrains] = useState<BrainSummaryRecord[]>([]);
  const [workingBrain, setWorkingBrain] = useState<BrainSummaryRecord | null>(null);
  const [workingBrains, setWorkingBrains] = useState<BrainSummaryRecord[]>([]);
  const [workingBrainsLoading, setWorkingBrainsLoading] = useState(false);
  const [history, setHistory] = useState<BrainSummaryRecord[]>([]);
  const [showHistory, setShowHistory] = useState(false);
  const [showMixer, setShowMixer] = useState(false);
  const [consolidateNotice, setConsolidateNotice] = useState<string | null>(null);
  const [activeBrain, setActiveBrain] = useState<BrainSummaryRecord | null>(null);
  const [selectedBrainId, setSelectedBrainId] = useState<string | null>(null);

  // Create Long-Term Brain state
  const [isCreating, setIsCreating] = useState(false);
  const [newName, setNewName] = useState('');
  const [newDescription, setNewDescription] = useState('');
  const [newTags, setNewTags] = useState('');
  const [newColor, setNewColor] = useState(BRAIN_ACCENT_SWATCHES[1]);

  // Create Working Brain state
  const [isCreatingWorking, setIsCreatingWorking] = useState(false);
  const [wbName, setWbName] = useState('');
  const [wbDescription, setWbDescription] = useState('');
  const [wbTags, setWbTags] = useState('');
  const [wbBusy, setWbBusy] = useState(false);

  // Edit Working Brain state
  const [editingWorkingId, setEditingWorkingId] = useState<string | null>(null);
  const [editWbName, setEditWbName] = useState('');
  const [editWbDescription, setEditWbDescription] = useState('');
  const [editWbTags, setEditWbTags] = useState('');

  // Promote state
  const [isPromoting, setIsPromoting] = useState(false);
  const [promoteName, setPromoteName] = useState('');
  const [promoteDesc, setPromoteDesc] = useState('');
  const [promoteIsGuardrail, setPromoteIsGuardrail] = useState(false);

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
      const res = await fetch('/api/domain-space/brains', { cache: 'no-store' });
      const rawData = await res.json().catch(() => null);
      if (!res.ok) {
        throw new Error(rawData?.error || `HTTP ${res.status}`);
      }
      const normalized = normalizeBrainsResponse(rawData);
      if (!normalized.valid) {
        throw new Error(
          normalized.error || 'Brains endpoint returned an invalid payload.',
        );
      }
      setBrains(normalized.brains);
      setWorkingBrains(normalized.workingBrains);
      setWorkingBrain((prev) => {
        if (!prev) return null;
        return normalized.workingBrains.find((brain) => brain.id === prev.id) || null;
      });
      setHistory(normalized.history);
    } catch (err) {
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
    const refreshOnFocus = () => {
      void loadBrains();
    };
    window.addEventListener('focus', refreshOnFocus);
    return () => window.removeEventListener('focus', refreshOnFocus);
  }, [loadBrains]);

  const parseTags = (raw: string) =>
    raw
      .split(',')
      .map((tag) => tag.trim().toLowerCase())
      .filter(Boolean)
      .slice(0, 16);

  const handleSelectWorkingBrain = useCallback((workingBrainId: string) => {
    const selected = workingBrains.find((brain) => brain.id === workingBrainId);
    if (!selected) {
      setError('Working Brain is no longer in the current collection. Refresh and try again.');
      return;
    }
    setSelectedBrainId(null);
    setWorkingBrain(selected);
    setError(null);
  }, [workingBrains]);

  const handleCreateWorkingBrain = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!wbName.trim()) return;
    setWbBusy(true);
    setError(null);
    try {
      const tags = parseTags(wbTags);
      const res = await fetch('/api/domain-space/brains/working/create', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: wbName.trim(),
          description: wbDescription.trim(),
          ...(tags.length > 0 ? { tags } : {}),
          select: false,
        }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok) throw new Error(data?.error || 'Failed to create Working Brain');
      const createdWorking = normalizeBrainRecord(data?.workingBrain);
      const nextWorkingList = Array.isArray(data?.workingBrains)
        ? data.workingBrains.map(normalizeBrainRecord).filter((b: BrainSummaryRecord | null): b is BrainSummaryRecord => Boolean(b))
        : null;
      if (!createdWorking && !nextWorkingList) {
        throw new Error(
          'Working Brain was not persisted: backend /api/domain-space/brains/working/create did not return the created Working Brain.',
        );
      }
      if (nextWorkingList) {
        setWorkingBrains(nextWorkingList);
      } else if (createdWorking) {
        syncUpdatedWorkingBrain(createdWorking);
      }
      setWbName('');
      setWbDescription('');
      setWbTags('');
      setIsCreatingWorking(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to create Working Brain.');
    } finally {
      setWbBusy(false);
    }
  };

  const startEditWorking = useCallback((brain: BrainSummaryRecord) => {
    setEditingWorkingId(brain.id);
    setEditWbName(brain.name || '');
    setEditWbDescription(brain.description || '');
    setEditWbTags(Array.isArray(brain.tags) ? brain.tags.join(', ') : '');
    setError(null);
  }, []);

  const submitEditWorking = async (event: React.FormEvent, id: string) => {
    event.preventDefault();
    if (!editWbName.trim()) return;
    setWbBusy(true);
    setError(null);
    try {
      const res = await fetch('/api/domain-space/brains/working/update', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          workingBrainId: id,
          name: editWbName.trim(),
          description: editWbDescription.trim(),
          tags: parseTags(editWbTags),
        }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok) throw new Error(data?.error || 'Failed to update Working Brain');
      const updatedWorking = normalizeBrainRecord(data?.workingBrain);
      const nextWorkingList = Array.isArray(data?.workingBrains)
        ? data.workingBrains.map(normalizeBrainRecord).filter((b: BrainSummaryRecord | null): b is BrainSummaryRecord => Boolean(b))
        : null;
      if (!updatedWorking && !nextWorkingList) {
        throw new Error(
          'Working Brain update was not persisted: backend did not return updated Working Brain data.',
        );
      }
      if (nextWorkingList) setWorkingBrains(nextWorkingList);
      if (updatedWorking) {
        syncUpdatedWorkingBrain(updatedWorking);
      }
      setEditingWorkingId(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to update Working Brain.');
    } finally {
      setWbBusy(false);
    }
  };

  const handleCreateBrain = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = newName.trim();
    if (!trimmed) return;
    setError(null);
    try {
      const parsedTags = parseTags(newTags);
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
      const data = await res.json().catch(() => null);
      if (!res.ok) throw new Error(data?.error || 'Failed to create Brain');
      const createdBrain = normalizeBrainRecord(data?.brain);
      const nextBrains = Array.isArray(data?.brains)
        ? data.brains.map(normalizeBrainRecord).filter((b: BrainSummaryRecord | null): b is BrainSummaryRecord => Boolean(b))
        : null;
      if (!createdBrain && !nextBrains) {
        throw new Error(
          'Brain was not persisted: backend /api/domain-space/brains did not return the created Brain.',
        );
      }
      if (nextBrains) {
        setBrains(nextBrains);
      } else if (createdBrain) {
        setBrains((prev) => [...prev, createdBrain]);
      }
      setNewName('');
      setNewDescription('');
      setNewTags('');
      setIsCreating(false);
      if (createdBrain) {
        setActiveBrain(createdBrain);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to create Brain');
    }
  };

  const handleDeleteBrain = useCallback(async (e: React.MouseEvent, brain: BrainSummaryRecord) => {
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
      if (selectedBrainId === brain.id) setSelectedBrainId(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to delete Brain');
    }
  }, [selectedBrainId]);

  const handleMountIntoWorking = useCallback(async (
    e: React.MouseEvent,
    brainId: string,
    op: BrainMountOp,
    weight = 1.0,
  ) => {
    e.stopPropagation();
    if (!workingBrain) {
      setError('Select a Working Brain node before composing its context.');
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
  }, [syncUpdatedWorkingBrain, workingBrain]);

  const handleUnmountFromWorking = async (e: React.MouseEvent, brainId: string) => {
    e.stopPropagation();
    if (!workingBrain) {
      setError('Select a Working Brain node before changing its mounted brains.');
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
      setError('Select a Working Brain node before editing its masks.');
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
      setError('Select a Working Brain node before editing its masks.');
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
      setError('Select a Working Brain node before saving it as a Persistent Brain.');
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
      setError('Select a Working Brain node before changing its router mode.');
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

  const handleUpdatePresetFromWorking = useCallback(async (e: React.MouseEvent, targetBrainId: string) => {
    e.stopPropagation();
    if (!workingBrain) {
      setError('Select a Working Brain node before consolidating it into a Persistent Brain.');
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
        `Updated preset "${data?.targetBrainName || targetBrainId}" from Working Brain: +${d.newMemoriesCount || 0} memories, +${d.newVoluntaryWiresCount || 0} wires, +${(d.newTags || []).length} tags.`,
      );
      void loadBrains();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to update Long-Term Brain preset');
    }
  }, [loadBrains, workingBrain]);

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

  const mountedList = useMemo(() => workingBrain?.mounts || [], [workingBrain?.mounts]);

  // Unified dual-constellation canvas groups matching constellations_menu_2d1338ad.png.
  const constellationGroups = useMemo<ConstellationMenuGroup[]>(() => {
    const persistentWorking = workingBrains.filter((b) => !b.expiresAt);
    const temporaryWorking = workingBrains.filter((b) => Boolean(b.expiresAt));
    const systemBrains = brains.filter((b) => b.isDefault);
    const customLongTerm = brains.filter((b) => !b.isDefault);

    const toWorkingItem = (brain: BrainSummaryRecord, idx: number): ConstellationMenuItem => ({
      id: brain.id,
      title: brain.name,
      shortLabel: shortConstellationLabel(brain.name, 14),
      subtitle: brain.expiresAt ? 'Temporary Working Brain' : 'Working Brain',
      description: brain.description || 'Temporary Working Brain workspace.',
      meta: `${(brain.mounts || []).length} mounted · ${(brain.autoMountMode || 'auto').toUpperCase()}`,
      icon: workingBrainIcon(brain, idx),
      selected: workingBrain?.id === brain.id,
      ariaLabel: `Working Brain ${brain.name}`,
      dataAttributes: {
        'data-working-brain-id': brain.id,
        'data-testid': `working-brain-item-${brain.id}`,
      },
      detailBody: (
        <div className="flex flex-wrap items-center gap-1.5 pt-1">
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              startEditWorking(brain);
            }}
            className="inline-flex items-center gap-1 rounded border border-sky-400/40 bg-sky-500/15 px-2 py-0.5 font-mono text-[10px] text-sky-100 hover:bg-sky-500/25 cursor-pointer"
          >
            <Pencil className="w-2.5 h-2.5" aria-hidden="true" />
            Edit details
          </button>
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              setWorkingBrain(brain);
              setActiveBrain(brain);
            }}
            className="inline-flex items-center gap-1 rounded border border-sky-400/40 bg-sky-500/15 px-2 py-0.5 font-mono text-[10px] text-sky-100 hover:bg-sky-500/25 cursor-pointer"
          >
            Open graph
          </button>
        </div>
      ),
      onClick: () => handleSelectWorkingBrain(brain.id),
      onDoubleClick: () => {
        setWorkingBrain(brain);
        setActiveBrain(brain);
      },
    });

    const toLongTermItem = (brain: BrainSummaryRecord): ConstellationMenuItem => {
      const mounted = mountedList.find((m) => m.brainId === brain.id);
      return {
        id: brain.id,
        title: brain.name,
        shortLabel: shortConstellationLabel(brain.name, 16),
        subtitle: brain.isDefault ? 'System Brain' : 'Long-Term Brain',
        description: brain.description || 'Default semantic vision graph and spatial memory substrate.',
        statusLabel: mounted ? (mounted.op === 'subtract' ? 'Subtracted' : 'Mounted') : undefined,
        meta: `${brain.tags?.length ? brain.tags.join(', ') : 'Semantic substrate'}`,
        icon: <Brain className="w-6 h-6" aria-hidden="true" />,
        selected: selectedBrainId === brain.id,
        ariaLabel: `Brain ${brain.name}`,
        dataAttributes: { 'data-brain-id': brain.id },
        detailBody: (
          <div className="flex flex-wrap items-center gap-1.5 pt-1">
            <button
              type="button"
              onClick={(e) => void handleMountIntoWorking(e, brain.id, 'add')}
              className="inline-flex items-center gap-1 rounded border border-emerald-400/40 bg-emerald-500/15 px-2 py-0.5 font-mono text-[10px] text-emerald-100 hover:bg-emerald-500/25 cursor-pointer"
              title={`Add ${brain.name} to selected Working Brain`}
            >
              <Plus className="w-2.5 h-2.5" aria-hidden="true" />
              Mount
            </button>
            <button
              type="button"
              onClick={(e) => void handleMountIntoWorking(e, brain.id, 'subtract')}
              className="inline-flex items-center gap-1 rounded border border-rose-400/40 bg-rose-500/15 px-2 py-0.5 font-mono text-[10px] text-rose-100 hover:bg-rose-500/25 cursor-pointer"
              title={`Subtract ${brain.name} from selected Working Brain`}
            >
              <Minus className="w-2.5 h-2.5" aria-hidden="true" />
              Subtract
            </button>
            <button
              type="button"
              onClick={(e) => void handleUpdatePresetFromWorking(e, brain.id)}
              className="inline-flex items-center gap-1 rounded border border-amber-400/40 bg-amber-500/15 px-2 py-0.5 font-mono text-[10px] text-amber-100 hover:bg-amber-500/25 cursor-pointer"
              title={`Merge Working Brain learnings into ${brain.name}`}
            >
              <BookmarkPlus className="w-2.5 h-2.5" aria-hidden="true" />
              Merge
            </button>
            {!brain.isDefault && (
              <button
                type="button"
                onClick={(e) => void handleDeleteBrain(e, brain)}
                className="inline-flex items-center gap-1 rounded border border-red-400/40 bg-red-500/15 px-2 py-0.5 font-mono text-[10px] text-red-100 hover:bg-red-500/25 cursor-pointer"
              >
                <Trash2 className="w-2.5 h-2.5" aria-hidden="true" />
                Delete
              </button>
            )}
          </div>
        ),
        onClick: () => setSelectedBrainId(brain.id),
        onDoubleClick: () => setActiveBrain(brain),
      };
    };

    const groups: ConstellationMenuGroup[] = [
      {
        id: 'working-brains',
        label: `Working Brains (${persistentWorking.length})`,
        subtitle: 'Working Brains Constellation Menu',
        motif: 'brain',
        tone: 'primary',
        items: persistentWorking.map((b, i) => toWorkingItem(b, i)),
        onAdd: () => setIsCreatingWorking(true),
        addLabel: 'New Working Brain',
        addDataAttributes: { 'data-add-working-brain-tile': 'true' },
      },
      {
        id: 'system-brains',
        label: 'Long-Term Brains',
        subtitle: 'System Brain Constellation',
        motif: 'system-brain',
        tone: 'secondary',
        items: systemBrains.map(toLongTermItem),
        onAdd: () => setIsCreating(true),
        addLabel: 'New Long-Term Brain',
        addDataAttributes: { 'data-add-brain-tile': 'true' },
      },
    ];

    if (temporaryWorking.length > 0) {
      groups.push({
        id: 'temporary-working-brains',
        label: `Temporary Working Brains (${temporaryWorking.length})`,
        subtitle: 'Expiring session workspaces',
        motif: 'cluster',
        tone: 'accent',
        items: temporaryWorking.map((b, i) => toWorkingItem(b, i + persistentWorking.length)),
      });
    }

    if (customLongTerm.length > 0) {
      groups.push({
        id: 'custom-long-term-brains',
        label: `Saved Presets (${customLongTerm.length})`,
        subtitle: 'Persistent domain brain presets',
        motif: 'cluster',
        tone: 'secondary',
        items: customLongTerm.map(toLongTermItem),
        onAdd: () => setIsCreating(true),
        addLabel: 'New Long-Term Brain',
      });
    }

    return groups;
  }, [
    brains,
    workingBrains,
    workingBrain,
    selectedBrainId,
    mountedList,
    handleSelectWorkingBrain,
    handleMountIntoWorking,
    handleUpdatePresetFromWorking,
    handleDeleteBrain,
    startEditWorking,
  ]);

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

  const hasFloatingOverlay =
    Boolean(error) ||
    Boolean(consolidateNotice) ||
    isCreatingWorking ||
    Boolean(editingWorkingId) ||
    isPromoting ||
    showHistory ||
    isCreating;

  return (
    <div className="relative h-full w-full" data-testid="brains-tile-menu">
      {/* ONE Full-Screen Unified Constellation Menu Canvas: Working Brains + Long-Term / System Brain */}
      <ConstellationTileGrid
        fullScreen
        overlayTopOffsetPx={overlayTopOffsetPx}
        groups={constellationGroups}
        ariaLabel="Cristos Constellation Menu"
        canvasTitle="Cristos"
        canvasSubtitle="Click to center · Double-click for details & controls"
        canvasTestId="brains-constellation-canvas"
        selectedItemId={workingBrain?.id ?? selectedBrainId}
        onSelectItem={(id) => {
          if (!id) {
            setWorkingBrain(null);
            setSelectedBrainId(null);
          }
        }}
        hoverHint="Click to center · Double-click for details"
        emptyText="No brains found in the backend state yet."
        headerActions={
          <div
            data-testid="working-brains-collection"
            className="flex flex-wrap items-center gap-3"
          >
            <button
              type="button"
              disabled={workingBrainsLoading || wbBusy}
              onClick={() => void loadBrains()}
              className="inline-flex items-center gap-1.5 bg-transparent border-0 px-1 py-1 font-sans text-[11px] uppercase tracking-[0.08em] text-white/65 hover:text-white transition-colors whitespace-nowrap cursor-pointer disabled:opacity-40"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${workingBrainsLoading ? 'animate-spin' : ''}`} />
              {workingBrainsLoading ? 'Refreshing…' : 'Refresh'}
            </button>
            <button
              type="button"
              onClick={() => setShowHistory((v) => !v)}
              className="inline-flex items-center gap-1.5 bg-transparent border-0 px-1 py-1 font-sans text-[11px] uppercase tracking-[0.08em] text-white/65 hover:text-white transition-colors whitespace-nowrap cursor-pointer"
            >
              <History className="w-3.5 h-3.5" />
              30d History ({history.length})
            </button>
            <button
              type="button"
              onClick={() => {
                setIsCreatingWorking((v) => !v);
                setError(null);
              }}
              className="inline-flex items-center gap-1.5 bg-transparent border-0 px-1 py-1 font-sans text-[11px] uppercase tracking-[0.08em] text-white/65 hover:text-white transition-colors whitespace-nowrap cursor-pointer"
            >
              New Working Brain
            </button>
            <button
              type="button"
              onClick={() => setIsCreating((v) => !v)}
              className="inline-flex items-center gap-1.5 bg-transparent border-0 px-1 py-1 font-sans text-[11px] font-medium uppercase tracking-[0.08em] text-white/90 hover:text-white transition-colors whitespace-nowrap cursor-pointer"
            >
              New Brain
            </button>
          </div>
        }
        onReorder={(reorderedIds) => {
          const wbMap = new Map(workingBrains.map((b) => [b.id, b]));
          const ltMap = new Map(brains.map((b) => [b.id, b]));
          const nextWb = reorderedIds.map((id) => wbMap.get(id)).filter((x): x is BrainSummaryRecord => Boolean(x));
          const nextLt = reorderedIds.map((id) => ltMap.get(id)).filter((x): x is BrainSummaryRecord => Boolean(x));
          if (nextWb.length === workingBrains.length) setWorkingBrains(nextWb);
          if (nextLt.length === brains.length) setBrains(nextLt);
        }}
        footerSlot={
          workingBrain ? (
            <div className="flex flex-wrap items-center gap-2">
              <span className="font-mono text-[11px] text-sky-200 mr-auto">
                Selected: <strong className="font-semibold">{workingBrain.name}</strong>
              </span>
              <Button variant="secondary" size="sm" onClick={() => setActiveBrain(workingBrain)} className="font-mono text-[10px] uppercase">
                Open
              </Button>
              <Button variant="secondary" size="sm" onClick={() => startEditWorking(workingBrain)} className="gap-1 font-mono text-[10px] uppercase">
                <Pencil className="w-3 h-3" />
                Edit
              </Button>
              <Button variant="secondary" size="sm" onClick={() => setShowMixer(true)} className="gap-1 font-mono text-[10px] uppercase">
                <Sliders className="w-3 h-3" />
                Mixer &amp; Masks
              </Button>
              <Button
                variant="secondary"
                size="sm"
                onClick={() => {
                  setPromoteName(
                    (workingBrain.mounts || []).length > 0
                      ? (workingBrain.mounts || []).map((m) => m.name).join(' + ')
                      : 'Custom Brain',
                  );
                  setPromoteDesc(workingBrain.description || '');
                  setIsPromoting((v) => !v);
                }}
                className="gap-1 font-mono text-[10px] uppercase text-emerald-300"
              >
                <BookmarkPlus className="w-3 h-3" />
                Save as Preset
              </Button>
              <Button variant="secondary" size="sm" onClick={() => void handleEjectWorking(workingBrain.id)} className="gap-1 font-mono text-[10px] uppercase">
                <LogOut className="w-3 h-3" />
                Eject
              </Button>
              <div className="flex items-center border border-[var(--atax-theme-node-border)] rounded-xs overflow-hidden">
                {(['auto', 'suggest', 'off'] as const).map((m) => (
                  <button
                    key={m}
                    type="button"
                    onClick={() => void handleSetAutoMountMode(m, workingBrain.id)}
                    className={`px-2 py-1 font-mono text-[10px] uppercase transition-colors cursor-pointer ${
                      (workingBrain.autoMountMode || 'auto') === m
                        ? 'bg-sky-500/25 text-sky-200 font-semibold'
                        : 'text-[var(--atax-theme-text-muted)] hover:text-[var(--atax-theme-node-text)]'
                    }`}
                  >
                    {m}
                  </button>
                ))}
              </div>
            </div>
          ) : null
        }
      />

      {/* Floating frosted-glass overlays for notices, create/edit/promote forms, and 30d history */}
      {hasFloatingOverlay && (
        <div
          data-constellation-overlay="true"
          className="fixed left-1/2 -translate-x-1/2 z-40 w-[min(920px,calc(100vw-32px))] flex flex-col gap-2.5 max-h-[calc(100dvh-200px)] overflow-y-auto"
          style={{ top: `${overlayTopOffsetPx + 48}px` }}
        >
          {error && (
            <div role="alert" className="px-3 py-2 rounded-md border border-red-500/40 bg-red-950/75 backdrop-blur-md font-mono text-xs text-red-200 shadow-lg">
              {error}
            </div>
          )}
          {consolidateNotice && (
            <div role="status" className="px-3 py-2 rounded-md border border-emerald-500/40 bg-emerald-950/65 backdrop-blur-md font-mono text-xs text-emerald-200 shadow-lg">
              {consolidateNotice}
            </div>
          )}

          {isCreatingWorking && (
            <form
              onSubmit={(e) => void handleCreateWorkingBrain(e)}
              data-testid="working-brain-create-form"
              className="border border-sky-400/50 bg-[#091224]/88 backdrop-blur-xl p-3.5 rounded-md flex flex-wrap items-center gap-2 shadow-2xl"
            >
              <input
                type="text"
                required
                autoFocus
                value={wbName}
                onChange={(e) => setWbName(e.target.value)}
                placeholder="Working Brain name..."
                className="flex-1 min-w-[180px] px-2.5 py-1.5 text-xs font-mono rounded-xs border border-[var(--atax-theme-node-border)] bg-[var(--atax-theme-canvas)]/90 text-[var(--atax-theme-node-text)]"
              />
              <input
                type="text"
                value={wbDescription}
                onChange={(e) => setWbDescription(e.target.value)}
                placeholder="Topic / purpose description..."
                className="flex-1 min-w-[220px] px-2.5 py-1.5 text-xs font-mono rounded-xs border border-[var(--atax-theme-node-border)] bg-[var(--atax-theme-canvas)]/90 text-[var(--atax-theme-node-text)]"
              />
              <input
                type="text"
                value={wbTags}
                onChange={(e) => setWbTags(e.target.value)}
                placeholder="Tags (comma-separated)"
                className="flex-1 min-w-[160px] px-2.5 py-1.5 text-xs font-mono rounded-xs border border-[var(--atax-theme-node-border)] bg-[var(--atax-theme-canvas)]/90 text-[var(--atax-theme-node-text)]"
              />
              <Button type="submit" variant="accent" size="sm" disabled={wbBusy} className="font-mono text-xs uppercase">
                {wbBusy ? 'Creating…' : 'Create'}
              </Button>
              <Button type="button" variant="secondary" size="sm" onClick={() => setIsCreatingWorking(false)} className="font-mono text-xs uppercase">
                Cancel
              </Button>
            </form>
          )}

          {editingWorkingId && (
            <form
              onSubmit={(e) => void submitEditWorking(e, editingWorkingId)}
              data-testid={`working-brain-edit-${editingWorkingId}`}
              className="border border-sky-400/50 bg-[#091224]/88 backdrop-blur-xl p-3.5 rounded-md flex flex-wrap items-center gap-2 shadow-2xl"
            >
              <input
                type="text"
                required
                value={editWbName}
                onChange={(e) => setEditWbName(e.target.value)}
                placeholder="Working Brain name..."
                className="flex-1 min-w-[160px] px-2.5 py-1.5 text-xs font-mono rounded-xs border border-[var(--atax-theme-node-border)] bg-[var(--atax-theme-canvas)]/90 text-[var(--atax-theme-node-text)]"
              />
              <input
                type="text"
                value={editWbDescription}
                onChange={(e) => setEditWbDescription(e.target.value)}
                placeholder="Description..."
                className="flex-1 min-w-[220px] px-2.5 py-1.5 text-xs font-mono rounded-xs border border-[var(--atax-theme-node-border)] bg-[var(--atax-theme-canvas)]/90 text-[var(--atax-theme-node-text)]"
              />
              <input
                type="text"
                value={editWbTags}
                onChange={(e) => setEditWbTags(e.target.value)}
                placeholder="Tags (comma-separated)"
                className="flex-1 min-w-[160px] px-2.5 py-1.5 text-xs font-mono rounded-xs border border-[var(--atax-theme-node-border)] bg-[var(--atax-theme-canvas)]/90 text-[var(--atax-theme-node-text)]"
              />
              <Button type="submit" variant="accent" size="sm" disabled={wbBusy} className="gap-1 font-mono text-xs uppercase">
                <Check className="w-3 h-3" />
                Save
              </Button>
              <Button type="button" variant="secondary" size="sm" onClick={() => setEditingWorkingId(null)} className="gap-1 font-mono text-xs uppercase">
                <X className="w-3 h-3" />
                Cancel
              </Button>
            </form>
          )}

          {isPromoting && (
            <form
              onSubmit={handlePromoteWorking}
              className="border border-emerald-500/50 bg-[#091224]/88 backdrop-blur-xl p-3.5 rounded-md flex flex-wrap items-center gap-2.5 shadow-2xl"
            >
              <input
                type="text"
                required
                value={promoteName}
                onChange={(e) => setPromoteName(e.target.value)}
                placeholder="Long-Term Brain name..."
                className="flex-1 min-w-[180px] px-3 py-1.5 text-xs font-mono rounded-xs border border-[var(--atax-theme-node-border)] bg-[var(--atax-theme-canvas)]/90 text-[var(--atax-theme-node-text)]"
              />
              <input
                type="text"
                value={promoteDesc}
                onChange={(e) => setPromoteDesc(e.target.value)}
                placeholder="What kind of work is this Long-Term Brain preset for?"
                className="flex-1 min-w-[200px] px-3 py-1.5 text-xs font-mono rounded-xs border border-[var(--atax-theme-node-border)] bg-[var(--atax-theme-canvas)]/90 text-[var(--atax-theme-node-text)]"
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
              className="border border-white/15 bg-[#091224]/88 backdrop-blur-xl rounded-md p-3.5 flex flex-col gap-2 shadow-2xl"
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
                      className="border border-[var(--atax-theme-node-border)] bg-[var(--atax-theme-canvas)]/90 rounded-xs p-2.5 flex items-center justify-between gap-2"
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
              data-testid="long-term-brain-create-form"
              className="border border-[var(--atax-theme-accent)]/60 bg-[#091224]/88 backdrop-blur-xl p-4 rounded-md flex flex-col gap-3 shadow-2xl"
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
                  autoFocus
                  value={newName}
                  onChange={(e) => setNewName(e.target.value)}
                  placeholder="Brain name (e.g. Audio DSP R&D)"
                  className="px-3 py-2 text-xs font-mono rounded-xs border border-[var(--atax-theme-node-border)] bg-[var(--atax-theme-canvas)]/90 text-[var(--atax-theme-node-text)] focus:outline-none focus:border-[var(--atax-theme-accent)]"
                />
                <input
                  type="text"
                  value={newDescription}
                  onChange={(e) => setNewDescription(e.target.value)}
                  placeholder="Short description..."
                  className="px-3 py-2 text-xs font-mono rounded-xs border border-[var(--atax-theme-node-border)] bg-[var(--atax-theme-canvas)]/90 text-[var(--atax-theme-node-text)] focus:outline-none focus:border-[var(--atax-theme-accent)]"
                />
                <input
                  type="text"
                  value={newTags}
                  onChange={(e) => setNewTags(e.target.value)}
                  placeholder="Tags (comma-separated, e.g. dsp, audio)"
                  className="px-3 py-2 text-xs font-mono rounded-xs border border-[var(--atax-theme-node-border)] bg-[var(--atax-theme-canvas)]/90 text-[var(--atax-theme-node-text)] focus:outline-none focus:border-[var(--atax-theme-accent)]"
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
                  Create &amp; Open Brain
                </Button>
              </div>
            </form>
          )}
        </div>
      )}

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
