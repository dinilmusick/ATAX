import React, { useCallback, useEffect, useState } from 'react';
import { Brain, Plus, Trash2, Sparkles, ArrowRight, Layers, StickyNote, GitCommitHorizontal } from 'lucide-react';
import { DndTileGrid, SortableTile } from './DndTileGrid';
import { VisionsGoalsGraphView } from './VisionsGoalsGraphView';
import type { BrainGraphRecord } from '../types/substrate';
import { Button } from './ui/Button';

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
  const [activeBrain, setActiveBrain] = useState<BrainSummaryRecord | null>(null);
  const [isCreating, setIsCreating] = useState(false);
  const [newName, setNewName] = useState('');
  const [newDescription, setNewDescription] = useState('');
  const [newTags, setNewTags] = useState('');
  const [newColor, setNewColor] = useState(BRAIN_ACCENT_SWATCHES[1]);
  const [error, setError] = useState<string | null>(null);

  const loadBrains = useCallback(async () => {
    onLoadingChange?.(true);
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
    } catch {
      setBrains((prev) => (prev.length > 0 ? prev : [FALLBACK_DEFAULT_BRAIN]));
    } finally {
      onLoadingChange?.(false);
    }
  }, [onLoadingChange]);

  useEffect(() => {
    void loadBrains();
  }, [loadBrains, refreshTick]);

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

  if (activeBrain) {
    return (
      <VisionsGoalsGraphView
        refreshTick={refreshTick}
        onLoadingChange={onLoadingChange}
        brainId={activeBrain.id}
        brainName={activeBrain.name}
        brainScopeKey={activeBrain.scopeKey}
        onBackToBrains={() => {
          setActiveBrain(null);
          void loadBrains();
        }}
      />
    );
  }

  return (
    <div className="flex-1 flex flex-col gap-4" data-testid="brains-tile-menu">
      <div className="flex flex-wrap items-center justify-between gap-3 border border-[var(--atax-theme-node-border)] bg-[var(--atax-theme-canvas-panel)] px-4 py-3 rounded-sm">
        <div className="flex items-center gap-3">
          <div className="w-9 h-9 rounded-sm border border-[var(--atax-theme-accent)]/50 bg-[var(--atax-theme-accent-soft)] flex items-center justify-center text-[var(--atax-theme-accent)]">
            <Brain className="w-5 h-5" />
          </div>
          <div>
            <h1 className="font-display text-base font-bold uppercase tracking-[0.12em] text-[var(--atax-theme-node-text)]">
              Brains
            </h1>
            <p className="font-mono text-[11px] text-[var(--atax-theme-text-muted)]">
              Double-click any Brain tile to enter its 64D semantic vision graph
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2">
          <span className="font-mono text-[10px] uppercase tracking-wider text-[var(--atax-theme-text-muted)] px-2 py-1 border border-[var(--atax-theme-node-border)] rounded-xs">
            {brains.length} {brains.length === 1 ? 'Brain' : 'Brains'}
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

      {isCreating && (
        <form
          onSubmit={handleCreateBrain}
          className="border border-[var(--atax-theme-accent)]/60 bg-[var(--atax-theme-canvas-panel)] p-4 rounded-sm flex flex-col gap-3"
        >
          <div className="flex items-center justify-between">
            <span className="font-display text-xs font-bold uppercase tracking-wider text-[var(--atax-theme-accent)] flex items-center gap-1.5">
              <Sparkles className="w-3.5 h-3.5" />
              Create New Semantic Brain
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

      <div className="flex-1 border border-[var(--atax-theme-node-border)] bg-[var(--atax-theme-canvas-panel)]/50 rounded-sm overflow-y-auto">
        <DndTileGrid
          items={brains}
          ariaLabel="Brains tile menu"
          gridClassName="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-4 gap-3.5 p-4"
          onReorder={(reorderedIds) => {
            setBrains((prev) => {
              const map = new Map(prev.map((b) => [b.id, b]));
              return reorderedIds.map((id) => map.get(id)).filter(Boolean) as BrainSummaryRecord[];
            });
          }}
          renderTile={(brain) => {
            const tags = Array.from(new Set([...(brain.tags || []), ...(brain.topTags || [])])).slice(0, 4);
            return (
              <SortableTile
                key={brain.id}
                id={brain.id}
                title={`Double-click to enter ${brain.name}`}
                ariaLabel={`Brain tile ${brain.name}`}
                onDoubleClick={() => setActiveBrain(brain)}
                dataAttributes={{ 'data-brain-id': brain.id }}
                className="!h-48 !p-3.5 !items-stretch !justify-between text-left border-[var(--atax-theme-node-border)] hover:border-[var(--atax-theme-accent)] transition-colors"
                header={
                  <div className="flex items-center justify-between w-full gap-2">
                    <div className="flex items-center gap-2 min-w-0">
                      <span
                        className="w-2.5 h-2.5 rounded-full shrink-0"
                        style={{ backgroundColor: brain.color || '#E04819' }}
                      />
                      <span className="font-display text-sm font-bold text-[var(--atax-theme-node-text)] truncate">
                        {brain.name}
                      </span>
                    </div>
                    {!brain.isDefault && (
                      <span
                        role="button"
                        tabIndex={0}
                        title={`Delete ${brain.name}`}
                        onClick={(e) => void handleDeleteBrain(e, brain)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') void handleDeleteBrain(e as unknown as React.MouseEvent, brain);
                        }}
                        className="p-1 rounded-xs text-[var(--atax-theme-text-muted)] hover:text-red-400 hover:bg-red-500/10"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </span>
                    )}
                  </div>
                }
                body={
                  <div className="flex flex-col justify-between h-full py-1.5 gap-2">
                    <p className="font-mono text-[11px] text-[var(--atax-theme-text-muted)] line-clamp-2">
                      {brain.description || '64D semantic vision graph'}
                    </p>
                    <div className="flex flex-wrap gap-1">
                      {tags.length > 0 ? (
                        tags.map((tag) => (
                          <span
                            key={tag}
                            className="px-1.5 py-0.5 rounded-xs bg-[var(--atax-theme-accent-soft)] text-[var(--atax-theme-accent)] font-mono text-[9px] uppercase"
                          >
                            #{tag}
                          </span>
                        ))
                      ) : (
                        <span className="font-mono text-[9px] uppercase text-[var(--atax-theme-text-muted)]/70">
                          64D Semantic Fabric Ready
                        </span>
                      )}
                    </div>
                  </div>
                }
                footer={
                  <div className="flex items-center justify-between w-full font-mono text-[10px] text-[var(--atax-theme-text-muted)]">
                    <div className="flex items-center gap-2.5">
                      <span className="inline-flex items-center gap-1" title="Custom Visions">
                        <Layers className="w-3 h-3" />
                        {brain.customVisionCount ?? 0}
                      </span>
                      <span className="inline-flex items-center gap-1" title="Sticky Notes">
                        <StickyNote className="w-3 h-3" />
                        {brain.stickyNoteCount ?? 0}
                      </span>
                      <span className="inline-flex items-center gap-1" title="Connections">
                        <GitCommitHorizontal className="w-3 h-3" />
                        {brain.edgeCount ?? 0}
                      </span>
                    </div>
                    <span
                      role="button"
                      tabIndex={0}
                      onClick={(e) => {
                        e.stopPropagation();
                        setActiveBrain(brain);
                      }}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') {
                          e.stopPropagation();
                          setActiveBrain(brain);
                        }
                      }}
                      className="inline-flex items-center gap-1 text-[var(--atax-theme-accent)] font-bold uppercase hover:underline"
                    >
                      Open
                      <ArrowRight className="w-3 h-3" />
                    </span>
                  </div>
                }
              />
            );
          }}
        />
      </div>
    </div>
  );
}

export default BrainsView;
