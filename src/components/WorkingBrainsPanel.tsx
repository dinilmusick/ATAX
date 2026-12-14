import React, { useState } from 'react';
import { Pencil, Plus, RefreshCw, Check, X } from 'lucide-react';
import type { BrainGraphRecord } from '../types/substrate';
import { Button } from './ui/Button';

export interface WorkingBrainsPanelProps {
  brains: BrainGraphRecord[];
  selectedId: string | null;
  loading?: boolean;
  error?: string | null;
  onSelect: (id: string) => Promise<void> | void;
  onCreate: (input: { name: string; description: string; tags?: string[] }) => Promise<void>;
  onUpdate?: (id: string, patch: { name?: string; description?: string; tags?: string[] }) => Promise<void>;
  onRefresh: () => Promise<void>;
}

export function WorkingBrainsPanel({
  brains,
  selectedId,
  loading = false,
  error = null,
  onSelect,
  onCreate,
  onUpdate,
  onRefresh,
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

  const parseTags = (raw: string) =>
    raw
      .split(',')
      .map((t) => t.trim().toLowerCase())
      .filter(Boolean)
      .slice(0, 16);

  const submitCreate = async (e: React.FormEvent) => {
    e.preventDefault();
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

  const submitEdit = async (e: React.FormEvent, id: string) => {
    e.preventDefault();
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

  const displayError = localError || error;

  return (
    <section
      data-testid="working-brains-collection"
      className="border border-sky-500/35 bg-[var(--atax-theme-canvas-panel)] rounded-sm p-3.5 flex flex-col gap-3"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-col gap-0.5">
          <span className="font-display text-xs font-bold uppercase tracking-wider text-[var(--atax-theme-node-text)]">
            Working Brains ({brains.length})
          </span>
          <span className="font-mono text-[10px] text-[var(--atax-theme-text-muted)]">
            Independent peer workspaces — each MCP client selects its own Working Brain by explicit ID.
          </span>
        </div>
        <div className="flex items-center gap-1.5">
          <Button
            variant="secondary"
            size="sm"
            disabled={loading || busy}
            onClick={() => void onRefresh()}
            title="Refresh Working Brains catalogue (including MCP-created brains)"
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
              setCreating((v) => !v);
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
        <div
          role="alert"
          data-testid="working-brains-error"
          className="font-mono text-[11px] text-red-200 border border-red-500/40 bg-red-950/35 px-2.5 py-1.5 rounded-xs"
        >
          {displayError}
        </div>
      )}

      {creating && (
        <form
          onSubmit={(e) => void submitCreate(e)}
          data-testid="working-brain-create-form"
          className="flex flex-wrap items-center gap-2 border border-sky-500/30 bg-[var(--atax-theme-canvas)] p-2.5 rounded-xs"
        >
          <input
            type="text"
            required
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="Working Brain name..."
            className="flex-1 min-w-[160px] px-2.5 py-1 text-xs font-mono rounded-xs border border-[var(--atax-theme-node-border)] bg-[var(--atax-theme-canvas-panel)] text-[var(--atax-theme-node-text)]"
          />
          <input
            type="text"
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            placeholder="Topic / purpose description..."
            className="flex-1 min-w-[200px] px-2.5 py-1 text-xs font-mono rounded-xs border border-[var(--atax-theme-node-border)] bg-[var(--atax-theme-canvas-panel)] text-[var(--atax-theme-node-text)]"
          />
          <input
            type="text"
            value={tagsText}
            onChange={(e) => setTagsText(e.target.value)}
            placeholder="Tags (comma-separated, optional)"
            className="flex-1 min-w-[160px] px-2.5 py-1 text-xs font-mono rounded-xs border border-[var(--atax-theme-node-border)] bg-[var(--atax-theme-canvas-panel)] text-[var(--atax-theme-node-text)]"
          />
          <Button type="submit" variant="accent" size="sm" disabled={busy} className="font-mono text-[10px] uppercase">
            {busy ? 'Creating...' : 'Create'}
          </Button>
          <Button
            type="button"
            variant="secondary"
            size="sm"
            disabled={busy}
            onClick={() => setCreating(false)}
            className="font-mono text-[10px] uppercase"
          >
            Cancel
          </Button>
        </form>
      )}

      {loading && brains.length === 0 ? (
        <div
          data-testid="working-brains-loading"
          className="font-mono text-[11px] text-[var(--atax-theme-text-muted)] py-3 text-center border border-dashed border-[var(--atax-theme-node-border)] rounded-xs"
        >
          Loading persisted Working Brains...
        </div>
      ) : brains.length === 0 ? (
        <div
          data-testid="working-brains-empty"
          className="font-mono text-[11px] text-[var(--atax-theme-text-muted)] py-3 text-center border border-dashed border-[var(--atax-theme-node-border)] rounded-xs"
        >
          No Working Brains persisted yet. Create one above or refresh after an MCP client creates one.
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-2">
          {brains.map((brain) => {
            const isSelected = brain.id === selectedId;
            const isEditing = editingId === brain.id;
            const mountsCount = Array.isArray(brain.mounts) ? brain.mounts.length : 0;
            const masksCount = Array.isArray(brain.masks) ? brain.masks.filter((m) => m.enabled !== false).length : 0;
            const tags = Array.isArray(brain.tags) ? brain.tags : [];

            if (isEditing) {
              return (
                <form
                  key={brain.id}
                  onSubmit={(e) => void submitEdit(e, brain.id)}
                  data-testid={`working-brain-edit-${brain.id}`}
                  className="p-2.5 rounded-xs border border-sky-400 bg-[var(--atax-theme-canvas)] flex flex-col gap-2"
                >
                  <div className="font-mono text-[10px] text-sky-300 truncate">Editing {brain.id}</div>
                  <input
                    type="text"
                    required
                    value={editName}
                    onChange={(e) => setEditName(e.target.value)}
                    placeholder="Working Brain name..."
                    className="px-2 py-1 text-xs font-mono rounded-xs border border-[var(--atax-theme-node-border)] bg-[var(--atax-theme-canvas-panel)] text-[var(--atax-theme-node-text)]"
                  />
                  <input
                    type="text"
                    value={editDescription}
                    onChange={(e) => setEditDescription(e.target.value)}
                    placeholder="Description..."
                    className="px-2 py-1 text-xs font-mono rounded-xs border border-[var(--atax-theme-node-border)] bg-[var(--atax-theme-canvas-panel)] text-[var(--atax-theme-node-text)]"
                  />
                  <input
                    type="text"
                    value={editTagsText}
                    onChange={(e) => setEditTagsText(e.target.value)}
                    placeholder="Tags (comma-separated)"
                    className="px-2 py-1 text-xs font-mono rounded-xs border border-[var(--atax-theme-node-border)] bg-[var(--atax-theme-canvas-panel)] text-[var(--atax-theme-node-text)]"
                  />
                  <div className="flex items-center justify-end gap-1.5">
                    <Button type="submit" variant="accent" size="sm" disabled={busy} className="gap-1 font-mono text-[10px] uppercase">
                      <Check className="w-3 h-3" />
                      Save
                    </Button>
                    <Button
                      type="button"
                      variant="secondary"
                      size="sm"
                      disabled={busy}
                      onClick={() => setEditingId(null)}
                      className="gap-1 font-mono text-[10px] uppercase"
                    >
                      <X className="w-3 h-3" />
                      Cancel
                    </Button>
                  </div>
                </form>
              );
            }

            return (
              <div
                key={brain.id}
                data-testid={`working-brain-item-${brain.id}`}
                onClick={() => void onSelect(brain.id)}
                role="button"
                tabIndex={0}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    void onSelect(brain.id);
                  }
                }}
                className={`text-left p-2.5 rounded-xs border transition-colors cursor-pointer flex flex-col gap-1.5 ${
                  isSelected
                    ? 'border-sky-400 bg-sky-500/15'
                    : 'border-[var(--atax-theme-node-border)] bg-[var(--atax-theme-canvas)] hover:border-sky-400/60'
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="font-display text-xs font-semibold text-[var(--atax-theme-node-text)] truncate">
                    {brain.name}
                  </span>
                  <div className="flex items-center gap-1 shrink-0">
                    {isSelected && (
                      <span className="font-mono text-[9px] uppercase px-1.5 py-0.5 rounded-xs bg-sky-500/20 text-sky-300">
                        Inspecting
                      </span>
                    )}
                    {onUpdate && (
                      <button
                        type="button"
                        aria-label={`Edit ${brain.name}`}
                        title="Edit Working Brain metadata"
                        onClick={(e) => {
                          e.stopPropagation();
                          startEdit(brain);
                        }}
                        className="p-1 rounded-xs text-[var(--atax-theme-text-muted)] hover:text-sky-300 hover:bg-sky-500/10"
                      >
                        <Pencil className="w-3 h-3" />
                      </button>
                    )}
                  </div>
                </div>
                <div className="font-mono text-[9px] text-[var(--atax-theme-text-muted)] truncate" title={brain.id}>
                  ID: {brain.id}
                </div>
                <div className="font-mono text-[10px] text-[var(--atax-theme-text-muted)] line-clamp-2">
                  {brain.description || 'No description'}
                </div>
                <div className="flex flex-wrap items-center gap-1.5 font-mono text-[9px] text-[var(--atax-theme-text-muted)] pt-0.5">
                  <span>{mountsCount} mounted</span>
                  <span>·</span>
                  <span>{masksCount} masks</span>
                  {brain.autoMountMode && (
                    <>
                      <span>·</span>
                      <span className="uppercase">{brain.autoMountMode}</span>
                    </>
                  )}
                  {brain.updatedAt && (
                    <>
                      <span>·</span>
                      <span>{new Date(brain.updatedAt).toLocaleDateString()}</span>
                    </>
                  )}
                </div>
                {tags.length > 0 && (
                  <div className="flex flex-wrap gap-1 pt-0.5">
                    {tags.slice(0, 4).map((tag) => (
                      <span
                        key={tag}
                        className="font-mono text-[9px] px-1.5 py-0.5 rounded-xs border border-[var(--atax-theme-node-border)] text-[var(--atax-theme-text-muted)]"
                      >
                        #{tag}
                      </span>
                    ))}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}
