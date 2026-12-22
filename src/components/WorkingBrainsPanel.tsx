import React, { useMemo, useState } from 'react';
import { Brain, Pencil, Plus, RefreshCw, Check, X, Sliders, BookmarkPlus, LogOut } from 'lucide-react';
import type { BrainGraphRecord } from '../types/substrate';
import { Button } from './ui/Button';
import { ConstellationTileGrid, type ConstellationMenuGroup } from './ConstellationTileGrid';
import { shortConstellationLabel } from '../utils/constellationLayout';

type AutoMountMode = 'off' | 'suggest' | 'auto';

export interface WorkingBrainsPanelProps {
  brains: BrainGraphRecord[];
  selectedId: string | null;
  loading?: boolean;
  error?: string | null;
  notice?: string | null;
  onSelect: (id: string) => Promise<void> | void;
  onOpen?: (id: string) => void;
  onCreate: (input: { name: string; description: string; tags?: string[] }) => Promise<void>;
  onUpdate?: (id: string, patch: { name?: string; description?: string; tags?: string[] }) => Promise<void>;
  onRefresh: () => Promise<void>;
  onMixer?: (id: string) => void;
  onPromote?: (id: string) => void;
  onEject?: (id: string) => Promise<void> | void;
  onSetAutoMountMode?: (id: string, mode: AutoMountMode) => Promise<void> | void;
}

export function WorkingBrainsPanel({
  brains,
  selectedId,
  loading = false,
  error = null,
  notice = null,
  onSelect,
  onOpen,
  onCreate,
  onUpdate,
  onRefresh,
  onMixer,
  onPromote,
  onEject,
  onSetAutoMountMode,
}: WorkingBrainsPanelProps) {
  const [creating, setCreating] = useState(false);
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [tagsText, setTagsText] = useState('');
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editName, setEditName] = useState('');
  const [editDescription, setEditDescription] = useState('');
  const [editTagsText, setEditTagsText] = useState('');
  const [busy, setBusy] = useState(false);
  const [localError, setLocalError] = useState<string | null>(null);
  const [orderedIds, setOrderedIds] = useState<string[]>([]);

  const orderedBrains = useMemo(() => {
    const order = new Map(orderedIds.map((id, index) => [id, index]));
    return [...brains].sort(
      (a, b) => (order.get(a.id) ?? Number.MAX_SAFE_INTEGER) - (order.get(b.id) ?? Number.MAX_SAFE_INTEGER),
    );
  }, [brains, orderedIds]);
  const selectedBrain = brains.find((brain) => brain.id === selectedId) || null;

  const parseTags = (raw: string) =>
    raw
      .split(',')
      .map((tag) => tag.trim().toLowerCase())
      .filter(Boolean)
      .slice(0, 16);

  const submitCreate = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!name.trim()) return;
    setBusy(true);
    setLocalError(null);
    try {
      const tags = parseTags(tagsText);
      await onCreate({
        name: name.trim(),
        description: description.trim(),
        ...(tags.length > 0 ? { tags } : {}),
      });
      setName('');
      setDescription('');
      setTagsText('');
      setCreating(false);
    } catch (err) {
      setLocalError(err instanceof Error ? err.message : 'Unable to create Working Brain.');
    } finally {
      setBusy(false);
    }
  };

  const startEdit = (brain: BrainGraphRecord) => {
    setEditingId(brain.id);
    setEditName(brain.name || '');
    setEditDescription(brain.description || '');
    setEditTagsText(Array.isArray(brain.tags) ? brain.tags.join(', ') : '');
    setLocalError(null);
  };

  const submitEdit = async (event: React.FormEvent, id: string) => {
    event.preventDefault();
    if (!onUpdate || !editName.trim()) return;
    setBusy(true);
    setLocalError(null);
    try {
      await onUpdate(id, {
        name: editName.trim(),
        description: editDescription.trim(),
        tags: parseTags(editTagsText),
      });
      setEditingId(null);
    } catch (err) {
      setLocalError(err instanceof Error ? err.message : 'Unable to update Working Brain.');
    } finally {
      setBusy(false);
    }
  };

  const groups = useMemo<ConstellationMenuGroup[]>(() => {
    const persistent = orderedBrains.filter((b) => !b.expiresAt);
    const temporary = orderedBrains.filter((b) => Boolean(b.expiresAt));
    const mapItem = (brain: BrainGraphRecord) => ({
      id: brain.id,
      title: brain.name,
      shortLabel: shortConstellationLabel(brain.name, 14),
      subtitle: brain.expiresAt ? 'Temporary Working Brain' : 'Working Brain',
      description: brain.description || 'Temporary Working Brain workspace.',
      icon: <Brain className="w-5 h-5" aria-hidden="true" />,
      selected: brain.id === selectedId,
      ariaLabel: `Working Brain ${brain.name}`,
      dataAttributes: {
        'data-working-brain-id': brain.id,
        'data-testid': `working-brain-item-${brain.id}`,
      },
      detailBody: onUpdate ? (
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            startEdit(brain);
          }}
          className="inline-flex items-center gap-1 rounded border border-sky-400/40 bg-sky-500/15 px-2 py-0.5 font-mono text-[10px] text-sky-100 hover:bg-sky-500/25 cursor-pointer"
        >
          <Pencil className="w-2.5 h-2.5" aria-hidden="true" />
          Edit
        </button>
      ) : undefined,
      onClick: () => void onSelect(brain.id),
      onDoubleClick: () => {
        void onSelect(brain.id);
        onOpen?.(brain.id);
      },
    });
    const out: ConstellationMenuGroup[] = [
      {
        id: 'persistent',
        label: `Working Brains (${persistent.length})`,
        subtitle: 'Working Brains Constellation Menu',
        motif: 'brain',
        tone: 'primary',
        items: persistent.map(mapItem),
        onAdd: () => setCreating(true),
        addLabel: 'New Working Brain',
        addDataAttributes: { 'data-add-working-brain-tile': 'true' },
      },
    ];
    if (temporary.length > 0) {
      out.push({
        id: 'temporary',
        label: `Temporary (${temporary.length})`,
        motif: 'cluster',
        tone: 'accent',
        items: temporary.map(mapItem),
      });
    }
    return out;
  }, [orderedBrains, selectedId, onSelect, onOpen, onUpdate]);

  const displayError = localError || error;

  return (
    <section
      data-testid="working-brains-collection"
      className="flex flex-col gap-3"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-col gap-0.5">
          <span className="font-display text-xs font-bold uppercase tracking-wider text-[var(--atax-theme-node-text)]">
            Working Brains ({brains.length})
          </span>
          <span className="font-mono text-[10px] text-[var(--atax-theme-text-muted)]">
            Select a workspace for this browser view; MCP clients bind their own sessions independently.
          </span>
        </div>
        <div className="flex items-center gap-1.5">
          <Button
            variant="secondary"
            size="sm"
            disabled={loading || busy}
            onClick={() => void onRefresh()}
            title="Refresh Working Brains catalogue"
            className="gap-1 font-mono text-[10px] uppercase"
          >
            <RefreshCw className={`w-3 h-3 ${loading ? 'animate-spin' : ''}`} />
            {loading ? 'Refreshing...' : 'Refresh'}
          </Button>
          <Button
            variant="secondary"
            size="sm"
            disabled={busy}
            onClick={() => {
              setCreating((value) => !value);
              setLocalError(null);
            }}
            className="gap-1 font-mono text-[10px] uppercase"
          >
            <Plus className="w-3 h-3" />
            New Working Brain
          </Button>
        </div>
      </div>

      {displayError && (
        <div role="alert" data-testid="working-brains-error" className="font-mono text-[11px] text-red-200 border border-red-500/40 bg-red-950/35 px-2.5 py-1.5 rounded-xs">
          {displayError}
        </div>
      )}
      {notice && (
        <div className="font-mono text-[10px] text-emerald-300 bg-emerald-500/10 border border-emerald-500/30 px-2.5 py-1.5 rounded-xs">
          {notice}
        </div>
      )}

      {creating && (
        <form
          onSubmit={(event) => void submitCreate(event)}
          data-testid="working-brain-create-form"
          className="flex flex-wrap items-center gap-2 border border-sky-500/30 bg-[var(--atax-theme-canvas)] p-2.5 rounded-xs"
        >
          <input
            type="text"
            required
            value={name}
            onChange={(event) => setName(event.target.value)}
            placeholder="Working Brain name..."
            className="flex-1 min-w-[160px] px-2.5 py-1 text-xs font-mono rounded-xs border border-[var(--atax-theme-node-border)] bg-[var(--atax-theme-canvas-panel)] text-[var(--atax-theme-node-text)]"
          />
          <input
            type="text"
            value={description}
            onChange={(event) => setDescription(event.target.value)}
            placeholder="Topic / purpose description..."
            className="flex-1 min-w-[200px] px-2.5 py-1 text-xs font-mono rounded-xs border border-[var(--atax-theme-node-border)] bg-[var(--atax-theme-canvas-panel)] text-[var(--atax-theme-node-text)]"
          />
          <input
            type="text"
            value={tagsText}
            onChange={(event) => setTagsText(event.target.value)}
            placeholder="Tags (comma-separated, optional)"
            className="flex-1 min-w-[160px] px-2.5 py-1 text-xs font-mono rounded-xs border border-[var(--atax-theme-node-border)] bg-[var(--atax-theme-canvas-panel)] text-[var(--atax-theme-node-text)]"
          />
          <Button type="submit" variant="accent" size="sm" disabled={busy} className="font-mono text-[10px] uppercase">
            {busy ? 'Creating...' : 'Create'}
          </Button>
          <Button type="button" variant="secondary" size="sm" disabled={busy} onClick={() => setCreating(false)} className="font-mono text-[10px] uppercase">
            Cancel
          </Button>
        </form>
      )}

      <ConstellationTileGrid
        groups={groups}
        ariaLabel="Working Brains Constellation Menu"
        onReorder={setOrderedIds}
        selectedItemId={selectedId}
        footerSlot={
          selectedBrain ? (
            <div className="flex flex-wrap items-center gap-2">
              <span className="font-mono text-[10px] uppercase text-[var(--atax-theme-text-muted)] mr-auto">
                Selected: {selectedBrain.name}
              </span>
              {onOpen && (
                <Button variant="secondary" size="sm" onClick={() => onOpen(selectedBrain.id)} className="font-mono text-[10px] uppercase">
                  Open
                </Button>
              )}
              {onMixer && (
                <Button variant="secondary" size="sm" onClick={() => onMixer(selectedBrain.id)} className="gap-1 font-mono text-[10px] uppercase">
                  <Sliders className="w-3 h-3" />
                  Mixer &amp; Masks
                </Button>
              )}
              {onPromote && (
                <Button variant="secondary" size="sm" onClick={() => onPromote(selectedBrain.id)} className="gap-1 font-mono text-[10px] uppercase text-emerald-300">
                  <BookmarkPlus className="w-3 h-3" />
                  Save as Preset
                </Button>
              )}
              {onEject && (
                <Button variant="secondary" size="sm" onClick={() => void onEject(selectedBrain.id)} className="gap-1 font-mono text-[10px] uppercase">
                  <LogOut className="w-3 h-3" />
                  Eject
                </Button>
              )}
              {onSetAutoMountMode && (
                <div className="flex items-center border border-[var(--atax-theme-node-border)] rounded-xs overflow-hidden">
                  {(['auto', 'suggest', 'off'] as const).map((mode) => (
                    <button
                      key={mode}
                      type="button"
                      onClick={() => void onSetAutoMountMode(selectedBrain.id, mode)}
                      className={`px-2 py-1 font-mono text-[10px] uppercase transition-colors cursor-pointer ${
                        (selectedBrain.autoMountMode || 'auto') === mode
                          ? 'bg-sky-500/25 text-sky-200 font-semibold'
                          : 'text-[var(--atax-theme-text-muted)] hover:text-[var(--atax-theme-node-text)]'
                      }`}
                    >
                      {mode}
                    </button>
                  ))}
                </div>
              )}
            </div>
          ) : null
        }
      />

      {editingId && (
        <form
          onSubmit={(event) => void submitEdit(event, editingId)}
          data-testid={`working-brain-edit-${editingId}`}
          className="border border-sky-400/50 bg-[var(--atax-theme-canvas)] p-3 rounded-xs flex flex-wrap items-center gap-2"
        >
          <input
            type="text"
            required
            value={editName}
            onChange={(event) => setEditName(event.target.value)}
            placeholder="Working Brain name..."
            className="flex-1 min-w-[160px] px-2 py-1 text-xs font-mono rounded-xs border border-[var(--atax-theme-node-border)] bg-[var(--atax-theme-canvas-panel)] text-[var(--atax-theme-node-text)]"
          />
          <input
            type="text"
            value={editDescription}
            onChange={(event) => setEditDescription(event.target.value)}
            placeholder="Description..."
            className="flex-1 min-w-[200px] px-2 py-1 text-xs font-mono rounded-xs border border-[var(--atax-theme-node-border)] bg-[var(--atax-theme-canvas-panel)] text-[var(--atax-theme-node-text)]"
          />
          <input
            type="text"
            value={editTagsText}
            onChange={(event) => setEditTagsText(event.target.value)}
            placeholder="Tags (comma-separated)"
            className="flex-1 min-w-[160px] px-2 py-1 text-xs font-mono rounded-xs border border-[var(--atax-theme-node-border)] bg-[var(--atax-theme-canvas-panel)] text-[var(--atax-theme-node-text)]"
          />
          <Button type="submit" variant="accent" size="sm" disabled={busy} className="gap-1 font-mono text-[10px] uppercase">
            <Check className="w-3 h-3" />
            Save
          </Button>
          <Button type="button" variant="secondary" size="sm" disabled={busy} onClick={() => setEditingId(null)} className="gap-1 font-mono text-[10px] uppercase">
            <X className="w-3 h-3" />
            Cancel
          </Button>
        </form>
      )}
    </section>
  );
}
